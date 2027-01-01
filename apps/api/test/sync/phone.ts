// NFR-02: a station phone without the phone: the app's own saving, queue and uploads (apps/station/src/sync/powersync.ts)
// on SQLite, against a real API. Only PowerSync's SDK is a stand-in (apps/station/src/testing/powersync-fake.ts).
import { request } from 'node:http';
import { resolve } from 'node:path';
import { vi } from 'vitest';
import type { Person, World } from '../support/world.js';

interface LocalSync {
  connect(device: object, session: object): Promise<void>;
  disconnect(): Promise<void>;
  save(table: string, values: Record<string, unknown>, createdBy: string): Promise<string>;
  uploadWhileSignedOut(device: object, onRemoved: () => void): () => void;
  watch(onChange: (snapshot: Snapshot) => void): () => void;
}
interface Snapshot {
  pending: number;
  attention: Refused[];
}
export interface Refused {
  opId: string;
  table: string;
  recordId: string;
  code: string;
  data: string;
}
interface Session {
  token: string;
  userId: string;
}
type Fetch = (input: string, init: RequestInit) => Promise<Response>;
interface Fake {
  phone: { name: string; connector: { uploadData(): Promise<void> } | null };
  PowerSyncDatabase: { prototype: Database };
}
interface Database {
  getCrudBatch(limit: number): Promise<{ complete(): Promise<void> } | null>;
  writeTransaction(run: unknown): Promise<unknown>;
}

// The app is made for Metro, not for Node, so its types are not checked from here: only what is used is named above.
const station = (file: string) => resolve(import.meta.dirname, '../../../station/src', file);
const fake = (await import(station('testing/powersync-fake.ts'))) as Fake;
const { createPowerSyncLocal } = (await import(station('sync/powersync.ts'))) as {
  createPowerSyncLocal(api: object): LocalSync;
};
const { createStationApi } = (await import(station('api.ts'))) as {
  createStationApi(
    url: string,
    fetchImpl: Fetch,
  ): { signIn(credential: string, staffNumber: string, pin: string): Promise<Session> };
};

/** Where an upload is cut off. Each but "its answer" is also where the app itself may be stopped. */
export const CUTS = {
  'before it leaves the phone': 'unsent',
  'with half of it sent': 'half',
  'while the server is still working on it': 'working',
  'after the server saved it, before the answer': 'saved',
  'after the answer, before anything is written down': 'answered',
  'after the refused ones are kept, before the batch is marked done': 'marking',
} as const;
export type Cut = (typeof CUTS)[keyof typeof CUTS];

let phones = 0;

export class Phone {
  /** The cut that the next upload meets, once. */
  cut: Cut | null = null;
  /** No connection at all. */
  offline = false;
  uploads = 0;
  private failed = 0;
  private readonly name = `phone-${++phones}`;
  private readonly open: Promise<unknown>[] = [];
  private readonly api;
  private local: LocalSync;
  private session: Session | null = null;
  private connector: { uploadData(): Promise<void> } | null = null;

  constructor(
    private readonly baseUrl: string,
    readonly device: World['device'],
  ) {
    this.api = createStationApi(baseUrl, (url, init) => this.fetch(url, init));
    this.local = this.start();
  }

  /** The app after a start: nothing of the one before is left but the file. */
  private start(): LocalSync {
    fake.phone.name = this.name;
    return createPowerSyncLocal(this.api);
  }

  /** Android stops the app, or the phone goes off: what it held in memory is gone. */
  async stopped(): Promise<void> {
    this.local = this.start();
    if (this.session) await this.connect(this.session);
  }

  async signIn(person: Person): Promise<void> {
    this.session = await this.api.signIn(this.device.credential, person.staffNumber, person.pin);
    await this.connect(this.session);
  }

  /** One phone at a time, as the stand-in remembers only the last one that connected. */
  private static connecting: Promise<void> = Promise.resolve();

  private connect(session: Session): Promise<void> {
    const next = Phone.connecting.then(async () => {
      const { credential, id: deviceId } = this.device;
      await this.local.connect({ deviceId, credential }, session);
      this.connector = fake.phone.connector!;
    });
    Phone.connecting = next.catch(() => undefined);
    return next;
  }

  /** Saves a record as a screen does, at a time the phone's clock shows. */
  async save(
    table: string,
    values: Record<string, unknown>,
    by: Person,
    at: Date,
  ): Promise<string> {
    vi.useFakeTimers({ toFake: ['Date'], now: at });
    try {
      return await this.local.save(table, values, by.userId);
    } finally {
      vi.useRealTimers();
    }
  }

  state(): Promise<Snapshot> {
    return new Promise((done) => {
      const stop = this.local.watch((snapshot) => {
        setTimeout(() => stop(), 0);
        done(snapshot);
      });
    });
  }

  /** PowerSync's own try of the queue. False when it was cut off; PowerSync tries again then. */
  async upload(): Promise<boolean> {
    await this.connect(this.session!);
    const undo = this.cutLocally();
    try {
      await this.connector!.uploadData();
      return true;
    } catch {
      return false;
    } finally {
      undo();
    }
  }

  /** DEV-06: the queue goes with the device's credential alone until it is empty. */
  async uploadSignedOut(): Promise<void> {
    await this.local.disconnect();
    this.session = null;
    for (;;) {
      const before = this.failed;
      const stop = this.local.uploadWhileSignedOut({ credential: this.device.credential }, () => {
        throw new Error('The device is not removed');
      });
      let pending: number;
      do {
        await new Promise((done) => setTimeout(done, 50));
        ({ pending } = await this.state());
      } while (pending > 0 && this.failed === before);
      // The app tries again after a minute; here at once.
      stop();
      if (pending === 0) return;
    }
  }

  /** Everything the server was still busy with when it was cut off. */
  async settled(): Promise<void> {
    await Promise.all(this.open);
  }

  private take(...cuts: Cut[]): Cut | null {
    if (!this.cut || !cuts.includes(this.cut)) return null;
    const cut = this.cut;
    this.cut = null;
    return cut;
  }

  private async fetch(url: string, init: RequestInit): Promise<Response> {
    if (this.offline) throw new TypeError('Network request failed');
    if (!url.endsWith('/sync/upload')) return fetch(url, init);
    this.uploads += 1;
    switch (this.take('unsent', 'half', 'working', 'saved')) {
      case 'unsent':
        break;
      case 'half':
        await this.sendHalf(url, init);
        break;
      case 'working':
        // Sent whole; the phone hears nothing more of it, and the server goes on by itself.
        this.open.push(fetch(url, { ...init, signal: null }).then((answer) => answer.text()));
        await new Promise((done) => setTimeout(done, 30));
        break;
      case 'saved':
        await (await fetch(url, init)).text();
        break;
      default:
        return fetch(url, init);
    }
    this.failed += 1;
    throw new TypeError('Network request failed');
  }

  private sendHalf(url: string, init: RequestInit): Promise<void> {
    const body = Buffer.from(init.body as string);
    return new Promise((done) => {
      const sending = request(url, {
        method: 'POST',
        headers: { ...(init.headers as Record<string, string>), 'content-length': body.length },
      });
      sending.on('error', () => done());
      sending.write(body.subarray(0, body.length / 2), () => sending.destroy());
      sending.on('close', () => done());
    });
  }

  /** The cuts after the answer: the phone's own database is not written to any more. */
  private cutLocally(): () => void {
    if (this.cut !== 'answered' && this.cut !== 'marking') return () => undefined;
    const { prototype } = fake.PowerSyncDatabase;
    const stopped = () => Promise.reject(new Error('The app was stopped'));
    const batch = prototype.getCrudBatch;
    const spies = [
      vi.spyOn(prototype, 'getCrudBatch').mockImplementation(async function (
        this: Database,
        limit,
      ) {
        const found = await batch.call(this, limit);
        return found && { ...found, complete: stopped };
      }),
      ...(this.cut === 'answered'
        ? [vi.spyOn(prototype, 'writeTransaction').mockImplementation(stopped)]
        : []),
    ];
    this.cut = null;
    return () => spies.forEach((spy) => spy.mockRestore());
  }
}
