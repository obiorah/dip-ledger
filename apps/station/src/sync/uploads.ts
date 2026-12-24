import type { DeviceStatus, SyncUploadResponse } from '@dip-ledger/contracts';
import type { StationApi } from '../api';
import {
  attentionFrom,
  toUploadEntries,
  withFirstOutcome,
  withRecordedCreator,
  type AttentionItem,
  type QueuedChange,
} from './outbox';
import { UploadBatch } from './upload-batch';

// DEV-03 / DEV-05 / DEV-06 / DEV-09: sending the local queue to POST /sync/upload, apart from the
// database itself, so it can be tested without native SQLite.

/**
 * DEV-06 (ADR 0010): how often the queue is tried while nobody is signed in. This runs only while
 * Android keeps the app running: once the app is closed or suspended, uploads resume when it is
 * opened again. There is no background service.
 */
export const SIGNED_OUT_UPLOAD_EVERY_MS = 60_000;

/** The first changes of the queue (PowerSync's CrudBatch); `complete` marks them uploaded. */
export interface QueuedBatch {
  crud: readonly QueuedChange[];
  complete(): Promise<void>;
}

/** The parts of the local database the upload uses. */
export interface UploadStore {
  /** The first `limit` queued changes, oldest first; null when nothing is queued. */
  getCrudBatch(limit: number): Promise<QueuedBatch | null>;
  countPending(): Promise<number>;
  keepForAttention(items: AttentionItem[]): Promise<void>;
  /** DEV-10: what the device reports, with `left` changes still to upload. */
  deviceStatus(left: number): Promise<DeviceStatus>;
  /** DEV-06: a signed-out upload was accepted then; it is shown as the last sync. */
  uploadedSignedOut(at: Date): Promise<void>;
}

/** As the signed-in staff member, or with only the device credential while nobody is. */
export type UploadAs = { token: string; userId: string } | { credential: string };

/**
 * Uploads queued changes, a batch at a time, while `keepGoing` says so. A refused or held change goes
 * to "needs attention" before its batch is marked done, so nothing is dropped (offline rule 6). A
 * network failure throws and the queue stays; the server makes the retry a no-op for changes it
 * already has (DEV-05).
 *
 * With only the credential (DEV-06, ADR 0010) the upload stops before the first change that does not
 * say who made it, and leaves it and everything after it for the next sign-in. The server answers a
 * change it already has with its first outcome, as nobody is signed in to ask (DEV-09).
 */
export async function uploadQueue(
  store: UploadStore,
  api: StationApi,
  as: UploadAs,
  batchSize: UploadBatch,
  keepGoing: () => boolean = () => true,
  now: () => Date = () => new Date(),
): Promise<{ deviceRevoked: boolean }> {
  const signedOut = 'credential' in as;
  while (keepGoing()) {
    let batch = await store.getCrudBatch(batchSize.size);
    if (!batch) break;
    if (signedOut) {
      const named = withRecordedCreator(batch.crud);
      if (named === 0) break;
      if (named < batch.crud.length) batch = await store.getCrudBatch(named);
      if (!batch) break;
    }
    const entries = toUploadEntries(batch.crud, signedOut ? '' : as.userId, now());
    // DEV-10: the server shows the manager what is left after this batch.
    const left = Math.max(0, (await store.countPending()) - entries.length);
    let response: SyncUploadResponse;
    try {
      response = await api.syncUpload(
        signedOut ? { credential: as.credential } : { token: as.token },
        entries,
        await store.deviceStatus(left),
      );
    } catch (error) {
      batchSize.failed(error);
      throw error;
    }
    batchSize.succeeded();
    const repeated = response.results.filter((result) => result.status === 'duplicate');
    if (!signedOut && repeated.length > 0) {
      const { decisions } = await api.syncDecisions(
        as.token,
        repeated.map((result) => result.opId),
      );
      response = withFirstOutcome(response, decisions);
    }
    await store.keepForAttention(attentionFrom(entries, response));
    await batch.complete();
    if (signedOut) await store.uploadedSignedOut(now());
    if (response.deviceRevoked) return { deviceRevoked: true };
  }
  return { deviceRevoked: false };
}

/** Calls `run` after `ms`; returns the cancel. */
export type Schedule = (run: () => void, ms: number) => () => void;

const afterTimeout: Schedule = (run, ms) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

export interface SignedOutOptions {
  /** DEV-02: the server said the device was removed; it wipes itself. */
  onRevoked(): void;
  /** DEV-12: false while this build is too old to upload. */
  mayUpload?: () => boolean;
  /** A try failed; the next one is a minute later. */
  onError?: (error: unknown) => void;
}

export interface Uploads {
  /** PowerSync's uploadData, as the signed-in staff member. */
  signedIn(token: string, userId: string): Promise<{ deviceRevoked: boolean }>;
  /** One upload with only the credential: a removed device's last one (DEV-02). */
  signedOut(credential: string): Promise<{ deviceRevoked: boolean }>;
  /**
   * DEV-06 (ADR 0010): uploads with the credential now and every minute while nobody is signed in.
   * Returns the stop, which resolves once an upload under way has finished.
   */
  whileSignedOut(credential: string, options: SignedOutOptions): () => Promise<void>;
}

/**
 * The device's uploads. One at a time: the queue's first changes are read again by the next upload
 * only after the last one marked them done, so signing in during a signed-out upload neither loses
 * nor sends anything twice.
 */
export function createUploads(
  store: UploadStore,
  api: StationApi,
  { every = SIGNED_OUT_UPLOAD_EVERY_MS, schedule = afterTimeout } = {},
): Uploads {
  const batchSize = new UploadBatch();
  let running: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(work: () => Promise<T>): Promise<T> => {
    const next = running.then(work, work);
    running = next.catch(() => undefined);
    return next;
  };
  const signedOut = (credential: string, keepGoing?: () => boolean) =>
    oneAtATime(() => uploadQueue(store, api, { credential }, batchSize, keepGoing));

  return {
    signedIn: (token, userId) =>
      oneAtATime(() => uploadQueue(store, api, { token, userId }, batchSize)),
    signedOut: (credential) => signedOut(credential),
    whileSignedOut(credential, { onRevoked, mayUpload = () => true, onError }) {
      let stopped = false;
      let cancel = () => {};
      const round = async (): Promise<void> => {
        try {
          if (mayUpload()) {
            // Checked again between batches: someone who signs in takes over at the next one.
            const { deviceRevoked } = await signedOut(credential, () => !stopped);
            if (deviceRevoked) {
              stopped = true;
              onRevoked();
              return;
            }
          }
        } catch (error) {
          onError?.(error);
        }
        if (!stopped) cancel = schedule(() => void (current = round()), every);
      };
      let current = round();
      return async () => {
        stopped = true;
        cancel();
        await current;
      };
    },
  };
}

/** DEV-06: the later of two ISO times; the shown last sync also moves with a signed-out upload. */
export function laterOf(a: string | null, b: string | null): string | null {
  if (!a || !b) return a ?? b;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}
