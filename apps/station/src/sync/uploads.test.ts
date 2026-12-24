import type { SyncUploadEntry, SyncUploadResult } from '@dip-ledger/contracts';
import { CREATOR_CHANGED } from '@dip-ledger/contracts';
import { NetworkError, type StationApi } from '../api';
import type { AttentionItem, QueuedChange } from './outbox';
import { createUploads, laterOf, type Schedule, type UploadStore } from './uploads';

const CREDENTIAL = 'tenant.device.secret';
const BISI = '0193f5d2-0000-4000-8000-0000000000b1';
const TUNDE = '0193f5d2-0000-4000-8000-0000000000b2';

let made = 0;
/** A change saved on the device by `createdBy`; without one, a change that does not say who made it. */
function change(createdBy: string | null = BISI, data: Record<string, unknown> = {}): QueuedChange {
  made += 1;
  return {
    clientId: made,
    id: `0193f5d2-0000-7000-8000-${String(made).padStart(12, '0')}`,
    op: 'PUT',
    table: 'fuel_sales',
    opData: data,
    ...(createdBy
      ? {
          metadata: JSON.stringify({
            opId: `op-${made}`,
            createdAt: '2026-12-24T08:00:00.000Z',
            createdBy,
          }),
        }
      : {}),
  };
}

/** The local queue, in memory, as PowerSync keeps it. */
function queueOf(changes: QueuedChange[]) {
  const queue = [...changes];
  const attention: AttentionItem[] = [];
  const signedOutAt: Date[] = [];
  const store: UploadStore = {
    async getCrudBatch(limit) {
      if (queue.length === 0) return null;
      const crud = queue.slice(0, limit);
      return {
        crud,
        complete: async () => {
          for (const done of crud) queue.splice(queue.indexOf(done), 1);
        },
      };
    },
    countPending: async () => queue.length,
    keepForAttention: async (items) => void attention.push(...items),
    deviceStatus: async (left) => ({
      appVersion: '0.1.0',
      batteryPercent: null,
      pendingUploads: left,
    }),
    uploadedSignedOut: async (at) => void signedOutAt.push(at),
  };
  return { queue, attention, signedOutAt, store };
}

type Auth = { token: string } | { credential: string };

/**
 * The server: applies a change once per opId (DEV-05). A change it already has is "duplicate" to a
 * signed-in upload, and its first outcome to one with only the credential (ADR 0010).
 */
function serverOf() {
  const first = new Map<string, Omit<SyncUploadResult, 'opId'>>();
  const server = {
    applied: [] as string[],
    calls: [] as { auth: Auth; opIds: string[] }[],
    reachable: true,
    /** Does the work but the answer never reaches the phone. */
    loseAnswer: false,
    revoked: false,
    /** Holds each upload's answer until the test lets it go. */
    gate: null as Promise<void> | null,
    outcome: (entry: SyncUploadEntry): Omit<SyncUploadResult, 'opId'> =>
      entry.data.refuse
        ? { status: 'rejected', code: 'METER_WENT_DOWN', reason: 'Closing is below opening' }
        : entry.data.hold
          ? { status: 'held', code: CREATOR_CHANGED, reason: 'Kept for a manager' }
          : { status: 'applied' },
  };
  const api = {
    syncUpload: jest.fn(async (auth: Auth, entries: SyncUploadEntry[]) => {
      if (!server.reachable) throw new NetworkError();
      server.calls.push({ auth, opIds: entries.map((entry) => entry.opId) });
      if (server.gate) await server.gate;
      const results = entries.map((entry): SyncUploadResult => {
        const before = first.get(entry.opId);
        if (before) {
          return 'credential' in auth
            ? { opId: entry.opId, ...before }
            : { opId: entry.opId, status: 'duplicate' };
        }
        const outcome = server.outcome(entry);
        first.set(entry.opId, outcome);
        if (outcome.status === 'applied') server.applied.push(entry.opId);
        return { opId: entry.opId, ...outcome };
      });
      if (server.loseAnswer) throw new NetworkError();
      return { results, deviceRevoked: server.revoked };
    }),
    syncDecisions: jest.fn(async (_token: string, opIds: string[]) => ({
      decisions: opIds.flatMap((opId) => {
        const before = first.get(opId);
        return before ? [{ opId, ...before }] : [];
      }),
    })),
  };
  return { server, api: api as unknown as StationApi };
}

/** A clock for the minute between tries: `next()` runs the try that is due. */
function scheduler() {
  const due: { run: () => void; cancelled: boolean }[] = [];
  const schedule: Schedule = (run) => {
    const entry = { run, cancelled: false };
    due.push(entry);
    return () => void (entry.cancelled = true);
  };
  return {
    schedule,
    waiting: () => due.filter((entry) => !entry.cancelled).length,
    next() {
      const entry = due.shift();
      if (entry && !entry.cancelled) entry.run();
    },
  };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const ignore = { onRevoked: () => undefined };

describe('DEV-06 uploads while nobody is signed in (ADR 0010)', () => {
  it('DEV-06 sends the queue with only the device credential, and shows it as the last sync', async () => {
    const { queue, signedOutAt, store } = queueOf([change(), change(TUNDE)]);
    const { server, api } = serverOf();
    const clock = scheduler();
    const stop = createUploads(store, api, { schedule: clock.schedule }).whileSignedOut(
      CREDENTIAL,
      ignore,
    );
    await settled();
    expect(server.calls).toEqual([{ auth: { credential: CREDENTIAL }, opIds: ['op-1', 'op-2'] }]);
    expect(queue).toEqual([]);
    expect(signedOutAt).toHaveLength(1);
    await stop();
  });

  it('DEV-06 tries again every minute, until stopped', async () => {
    const { queue, store } = queueOf([change()]);
    const { server, api } = serverOf();
    const clock = scheduler();
    const errors: unknown[] = [];
    server.reachable = false;
    const stop = createUploads(store, api, { schedule: clock.schedule }).whileSignedOut(
      CREDENTIAL,
      { ...ignore, onError: (error) => errors.push(error) },
    );
    await settled();
    expect(errors).toEqual([expect.any(NetworkError)]);
    expect(queue).toHaveLength(1);

    server.reachable = true;
    clock.next();
    await settled();
    expect(queue).toEqual([]);
    expect(clock.waiting()).toBe(1);
    await stop();
    expect(clock.waiting()).toBe(0);
  });

  it('DEV-06 stops before a change that does not say who made it, and leaves it and the rest for the next sign-in', async () => {
    const named = change();
    const unnamed = change(null);
    const after = change();
    const { queue, store } = queueOf([named, unnamed, after]);
    const { server, api } = serverOf();
    const uploads = createUploads(store, api, { schedule: scheduler().schedule });

    const stop = uploads.whileSignedOut(CREDENTIAL, ignore);
    await settled();
    await stop();
    expect(server.calls).toEqual([{ auth: { credential: CREDENTIAL }, opIds: ['op-4'] }]);
    expect(queue).toEqual([unnamed, after]);

    // Nothing at the head says who made it: nothing is sent at all.
    const again = uploads.whileSignedOut(CREDENTIAL, ignore);
    await settled();
    await again();
    expect(server.calls).toHaveLength(1);

    // The next person to sign in sends them, the unnamed one as theirs.
    await uploads.signedIn('token-1', TUNDE);
    expect(server.calls[1]).toEqual({
      auth: { token: 'token-1' },
      opIds: [`queue-fuel_sales-${unnamed.id}-${unnamed.clientId}`, 'op-6'],
    });
    expect(queue).toEqual([]);
  });

  it('DEV-06 DEV-09 a refused or a held change whose answer was lost still reaches "needs attention"', async () => {
    const refused = change(BISI, { refuse: true });
    const held = change(BISI, { hold: true });
    const { queue, attention, store } = queueOf([refused, held]);
    const { server, api } = serverOf();
    const clock = scheduler();
    server.loseAnswer = true;
    const stop = createUploads(store, api, { schedule: clock.schedule }).whileSignedOut(
      CREDENTIAL,
      ignore,
    );
    await settled();
    expect(queue).toHaveLength(2);
    expect(attention).toEqual([]);

    // The next try is answered with what became of them the first time, not "duplicate".
    server.loseAnswer = false;
    clock.next();
    await settled();
    await stop();
    expect(queue).toEqual([]);
    expect(attention).toEqual([
      expect.objectContaining({ opId: 'op-7', code: 'METER_WENT_DOWN' }),
      expect.objectContaining({ opId: 'op-8', code: CREATOR_CHANGED }),
    ]);
  });

  it('DEV-06 signing in during a signed-out upload: one uploader at a time, nothing lost or sent twice', async () => {
    const { queue, store } = queueOf([change(), change()]);
    const { server, api } = serverOf();
    const uploads = createUploads(store, api, { schedule: scheduler().schedule });
    let release = () => {};
    server.gate = new Promise((resolve) => (release = resolve));

    const stop = uploads.whileSignedOut(CREDENTIAL, ignore);
    await settled();
    expect(server.calls).toHaveLength(1);
    // Bisi signs in while the upload is under way, and saves another change.
    const stopping = stop();
    queue.push(change());
    const signedIn = uploads.signedIn('token-1', BISI);
    await settled();
    expect(server.calls).toHaveLength(1);

    release();
    await Promise.all([stopping, signedIn]);
    expect(server.calls).toEqual([
      { auth: { credential: CREDENTIAL }, opIds: ['op-9', 'op-10'] },
      { auth: { token: 'token-1' }, opIds: ['op-11'] },
    ]);
    expect(server.applied).toEqual(['op-9', 'op-10', 'op-11']);
    expect(queue).toEqual([]);
  });

  it('DEV-06 signing in when the signed-out answer was lost sends it again, and the server applies it once', async () => {
    const { queue, attention, store } = queueOf([change()]);
    const { server, api } = serverOf();
    const uploads = createUploads(store, api, { schedule: scheduler().schedule });
    server.loseAnswer = true;
    const stop = uploads.whileSignedOut(CREDENTIAL, ignore);
    await settled();
    await stop();
    server.loseAnswer = false;
    await uploads.signedIn('token-1', BISI);
    expect(server.calls.map((call) => call.opIds)).toEqual([['op-12'], ['op-12']]);
    expect(server.applied).toEqual(['op-12']);
    expect(queue).toEqual([]);
    expect(attention).toEqual([]);
  });

  it('DEV-02 a removed device learns it at a signed-out upload, and stops trying', async () => {
    const { store } = queueOf([change()]);
    const { server, api } = serverOf();
    const clock = scheduler();
    server.revoked = true;
    const onRevoked = jest.fn();
    const stop = createUploads(store, api, { schedule: clock.schedule }).whileSignedOut(
      CREDENTIAL,
      { onRevoked },
    );
    await settled();
    expect(onRevoked).toHaveBeenCalledTimes(1);
    expect(clock.waiting()).toBe(0);
    await stop();
  });

  it('DEV-12 an app too old to upload keeps its queue and does not try', async () => {
    const { queue, store } = queueOf([change()]);
    const { server, api } = serverOf();
    const stop = createUploads(store, api, { schedule: scheduler().schedule }).whileSignedOut(
      CREDENTIAL,
      { ...ignore, mayUpload: () => false },
    );
    await settled();
    await stop();
    expect(server.calls).toEqual([]);
    expect(queue).toHaveLength(1);
  });

  it('DEV-06 the last sync shown is the later of the last download and the last signed-out upload', () => {
    expect(laterOf('2026-12-24T08:00:00.000Z', '2026-12-24T09:00:00.000Z')).toBe(
      '2026-12-24T09:00:00.000Z',
    );
    expect(laterOf('2026-12-24T10:00:00.000Z', '2026-12-24T09:00:00.000Z')).toBe(
      '2026-12-24T10:00:00.000Z',
    );
    expect(laterOf(null, '2026-12-24T09:00:00.000Z')).toBe('2026-12-24T09:00:00.000Z');
    expect(laterOf(null, null)).toBeNull();
  });
});
