import { useEffect, useRef, useState } from 'react';
import type { DocumentInput } from '@dip-ledger/contracts';
import { looksLikeJpeg, MAX_PHOTO_BYTES, PHOTO_CONTENT_TYPE } from '@dip-ledger/domain';
import { ApiError, serverUnreachable, type StationApi } from '../api';
import { t } from '../i18n';
import { isHeld, type AttentionItem } from '../sync/outbox';
import { inOrder } from '../sync/in-order';
import { newId } from '../sync/ids';
import { reportError } from '../error-reports';

// NFR-22, SHF-01, SHF-13: the device's photos of its records. A photo is queued here at once, beside the
// record's own save and never in its way, and goes to the server only once the record has.

export type PhotoType =
  'meter_photo' | 'terminal_summary' | 'dip_photo' | 'expense_receipt' | 'write_off_photo';

/** A photo as the camera took it. */
export interface TakenPhoto {
  /** The JPEG, base64. */
  content: string;
  sizeBytes: number;
}

export interface QueuedPhoto {
  id: string;
  docType: PhotoType;
  entityId: string;
  nozzleId: string | null;
  content: string;
  sizeBytes: number;
  createdBy: string;
  createdAt: string;
  /** Why the server did not keep it; null while it waits. */
  problem: string | null;
  /** Its record is still in the device outbox. */
  recordPending: boolean;
}

/** What the home screen says about the photos. */
export interface PhotoSummary {
  waiting: number;
  notKept: { id: string; docType: PhotoType; problem: string }[];
}

export const NO_PHOTOS: PhotoSummary = { waiting: 0, notKept: [] };

const NO_ATTENTION: readonly AttentionItem[] = [];

export interface PhotoStore {
  /** Queues a photo of a record just saved on the device. Never throws: a photo must not cost a save. */
  add(photo: {
    docType: PhotoType;
    entityId: string;
    nozzleId?: string | null;
    taken: TakenPhoto;
    createdBy: string;
  }): Promise<void>;
  /** Every queued photo, oldest first. */
  all(): Promise<QueuedPhoto[]>;
  /** The server kept it, or someone dismissed it. */
  drop(id: string): Promise<void>;
  /** The server refused it, for this reason. */
  refuse(id: string, problem: string): Promise<void>;
  /** Calls `onChange` now and whenever the queue, or the outbox, changes; returns the unsubscribe. */
  watch(onChange: (photos: QueuedPhoto[]) => void): () => void;
}

/** The smallest part of a PowerSync database the store uses, so tests can give their own. */
export interface PhotoDb {
  getAll<T>(sql: string, params?: unknown[]): Promise<T[]>;
  execute(sql: string, params?: unknown[]): Promise<unknown>;
  onChangeWithCallback(
    handler: { onChange: () => void },
    options: { tables: string[]; signal: AbortSignal },
  ): void;
}

interface PhotoRow {
  id: string;
  doc_type: PhotoType;
  entity_id: string;
  nozzle_id: string | null;
  content: string;
  size_bytes: number;
  created_by: string;
  created_at: string;
  problem: string | null;
  pending: number;
}

export function sqlitePhotoStore(db: PhotoDb): PhotoStore {
  const all = async () =>
    (
      await db.getAll<PhotoRow>(
        // The record is still queued while a change in the outbox names its id (as the dips do).
        `SELECT q.*, EXISTS (SELECT 1 FROM ps_crud c WHERE c.data LIKE '%' || q.entity_id || '%') AS pending
           FROM photo_queue q ORDER BY q.created_at`,
      )
    ).map((row): QueuedPhoto => ({
      id: row.id,
      docType: row.doc_type,
      entityId: row.entity_id,
      nozzleId: row.nozzle_id,
      content: row.content,
      sizeBytes: Number(row.size_bytes),
      createdBy: row.created_by,
      createdAt: row.created_at,
      problem: row.problem,
      recordPending: Boolean(row.pending),
    }));
  return {
    async add({ docType, entityId, nozzleId = null, taken, createdBy }) {
      try {
        await db.execute(
          `INSERT INTO photo_queue (id, doc_type, entity_id, nozzle_id, content, size_bytes, created_by,
                                    created_at, problem)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
          [
            newId(),
            docType,
            entityId,
            nozzleId,
            taken.content,
            taken.sizeBytes,
            createdBy,
            new Date().toISOString(),
          ],
        );
      } catch (error) {
        console.warn('A photo was not queued', error);
        reportError(error, 'photos.queue');
      }
    },
    all,
    async drop(id) {
      await db.execute('DELETE FROM photo_queue WHERE id = ?', [id]);
    },
    async refuse(id, problem) {
      await db.execute('UPDATE photo_queue SET problem = ? WHERE id = ?', [problem, id]);
    },
    watch(onChange) {
      let live = true;
      const emit = inOrder(
        () =>
          all().catch((error: unknown) => {
            reportError(error, 'photos.read');
            return [];
          }),
        (photos) => {
          if (live) onChange(photos);
        },
      );
      emit();
      const abort = new AbortController();
      db.onChangeWithCallback(
        { onChange: emit },
        { tables: ['photo_queue', 'ps_crud'], signal: abort.signal },
      );
      return () => {
        live = false;
        abort.abort();
      };
    },
  };
}

/** For tests and previews: keeps the queue in memory; `pending` names the records still in the outbox. */
export function memoryPhotoStore(pending: Set<string> = new Set()): PhotoStore & {
  photos: Omit<QueuedPhoto, 'recordPending'>[];
} {
  const photos: Omit<QueuedPhoto, 'recordPending'>[] = [];
  const listeners = new Set<(photos: QueuedPhoto[]) => void>();
  const all = () =>
    Promise.resolve(
      photos.map((photo) => ({ ...photo, recordPending: pending.has(photo.entityId) })),
    );
  const changed = () => void all().then((now) => listeners.forEach((listener) => listener(now)));
  return {
    photos,
    async add({ docType, entityId, nozzleId = null, taken, createdBy }) {
      photos.push({
        id: newId(),
        docType,
        entityId,
        nozzleId,
        content: taken.content,
        sizeBytes: taken.sizeBytes,
        createdBy,
        createdAt: new Date().toISOString(),
        problem: null,
      });
      changed();
    },
    all,
    async drop(id) {
      const at = photos.findIndex((photo) => photo.id === id);
      if (at >= 0) photos.splice(at, 1);
      changed();
    },
    async refuse(id, problem) {
      const photo = photos.find((each) => each.id === id);
      if (photo) photo.problem = problem;
      changed();
    },
    watch(onChange) {
      listeners.add(onChange);
      void all().then(onChange);
      return () => listeners.delete(onChange);
    },
  };
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** The bytes of base64 text (the camera's), without relying on `atob`. */
export function base64Bytes(text: string): Uint8Array {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, '');
  const bytes = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let bits = 0;
  let value = 0;
  let at = 0;
  for (const char of clean) {
    value = ((value << 6) | ALPHABET.indexOf(char)) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[at++] = (value >> bits) & 0xff;
    }
  }
  return bytes.slice(0, at);
}

/** How many bytes base64 text holds. */
export function base64Size(text: string): number {
  const clean = text.replace(/[^A-Za-z0-9+/=]/g, '');
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.floor((clean.length * 3) / 4) - padding;
}

/** NFR-22: a photo the camera took, or why it can't be kept. */
export function photoOf(
  content: string,
  maxBytes = MAX_PHOTO_BYTES,
): TakenPhoto | 'too-large' | 'unreadable' {
  const sizeBytes = base64Size(content);
  if (sizeBytes <= 0 || !looksLikeJpeg(base64Bytes(content.slice(0, 8)))) return 'unreadable';
  if (sizeBytes > maxBytes) return 'too-large';
  return { content, sizeBytes };
}

const inputOf = (photo: QueuedPhoto): DocumentInput => ({
  id: photo.id,
  docType: photo.docType,
  entityId: photo.entityId,
  nozzleId: photo.nozzleId,
  contentType: PHOTO_CONTENT_TYPE,
  sizeBytes: photo.sizeBytes,
});

/**
 * NFR-22: sends the queued photos whose record is on the server, one at a time, oldest first. Stops at
 * the first sign of no connection; tries again next time. A refusal stays on the device, with its reason.
 * Returns how many the server kept.
 */
export async function sendPhotos(
  store: PhotoStore,
  api: StationApi,
  token: string,
): Promise<number> {
  const { documentUpload, documentPut, documentStored } = api;
  if (!documentUpload || !documentPut || !documentStored) return 0;
  let kept = 0;
  for (const photo of await store.all()) {
    if (photo.problem !== null || photo.recordPending) continue;
    const input = inputOf(photo);
    try {
      const answer = await documentUpload(token, input);
      if (answer.status === 'upload') {
        await documentPut(answer.uploadUrl, answer.headers, base64Bytes(photo.content));
        await documentStored(token, input);
      }
      await store.drop(photo.id);
      kept += 1;
    } catch (error) {
      if (serverUnreachable(error)) return kept;
      // Its record is not on the server yet, such as one held for a manager: it waits.
      if (error instanceof ApiError && (error.status === 404 || error.code === 'UPLOAD_FAILED'))
        continue;
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
        await store.refuse(photo.id, error.message);
        continue;
      }
      // The server's own trouble: next time.
      return kept;
    }
  }
  return kept;
}

/**
 * NFR-22, DEV-09 (P1.4 walk): a photo whose record the server refused for good will never be kept, so it
 * is shown as not kept, with the record's reason, and the person can remove it. A record held for a
 * manager may still be approved: its photo keeps waiting. Returns how many were marked.
 */
export async function refuseWithRecord(
  store: PhotoStore,
  attention: readonly AttentionItem[],
): Promise<number> {
  const refused = new Map(
    attention.filter((item) => !isHeld(item)).map((item) => [item.recordId, item.reason]),
  );
  let marked = 0;
  for (const photo of await store.all()) {
    const reason = refused.get(photo.entityId);
    if (photo.problem !== null || reason === undefined) continue;
    await store.refuse(photo.id, t('photo.recordRefused', { reason }));
    marked += 1;
  }
  return marked;
}

/** How often the queue is tried while someone is signed in with the server. */
export const PHOTO_SEND_EVERY_MS = 60_000;

/**
 * NFR-22: while someone is signed in with the server, sends the photos whose record has gone up, at once
 * and every minute. Returns what the home screen shows.
 */
export function usePhotos(
  store: PhotoStore | undefined,
  api: StationApi,
  token: string | null,
  /** The device's refused and held changes (DEV-09): a refused record's photo is not kept. */
  attention: readonly AttentionItem[] = NO_ATTENTION,
): PhotoSummary {
  const [photos, setPhotos] = useState<QueuedPhoto[]>([]);
  const sending = useRef(false);
  useEffect(() => store?.watch(setPhotos), [store]);
  useEffect(() => {
    if (store && attention.length > 0)
      void refuseWithRecord(store, attention).catch((error: unknown) =>
        console.warn('Photos of refused records were not marked', error),
      );
  }, [store, attention]);
  const ready = photos.filter((photo) => photo.problem === null && !photo.recordPending).length;
  useEffect(() => {
    if (!store || !token) return;
    let live = true;
    const send = async () => {
      if (sending.current || !live) return;
      sending.current = true;
      try {
        await sendPhotos(store, api, token);
      } catch (error) {
        console.warn('Photos were not sent', error);
        reportError(error, 'photos.send');
      } finally {
        sending.current = false;
      }
    };
    if (ready > 0) void send();
    const timer = setInterval(() => void send(), PHOTO_SEND_EVERY_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [store, api, token, ready]);
  return {
    waiting: photos.filter((photo) => photo.problem === null).length,
    notKept: photos.flatMap((photo) =>
      photo.problem === null
        ? []
        : [{ id: photo.id, docType: photo.docType, problem: photo.problem }],
    ),
  };
}
