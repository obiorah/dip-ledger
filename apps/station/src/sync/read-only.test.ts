import type {
  Announcement,
  RegisteredDevice,
  StoredAnswer,
  SyncToken,
} from '@dip-ledger/contracts';
import { NetworkError, type StaffSession, type StationApi } from '../api';
import { forgetFiles } from '../testing/powersync-fake';
import { announcementFor, ReadOnlyError } from './from-dip-ledger';
import { createPowerSyncLocal } from './powersync';
import type { LocalSync, SyncSnapshot } from './local-sync';

jest.mock('@powersync/react-native', () => jest.requireActual('../testing/powersync-fake'));

// BR-SUB-03, BR-SUB-09, ADM-08: what the phone keeps of the server's answer, in the app's own sync code.

const USER = '0193f5d2-0000-4000-8000-000000000004';
const OTHER = '0193f5d2-0000-4000-8000-000000000005';
const device = { deviceId: 'd', credential: 'c' } as RegisteredDevice;
const session = { token: 'token-1', userId: USER } as StaffSession;

let readOnly: boolean | undefined;
let offline: boolean;
let news: Announcement[];
let lost: boolean;
let sent: (StoredAnswer | undefined)[];
const api = () =>
  ({
    syncToken: async (
      _token: string,
      _time?: string,
      _status?: unknown,
      stored?: StoredAnswer,
    ): Promise<SyncToken> => {
      if (offline) throw new NetworkError();
      sent.push(stored);
      if (lost) throw new NetworkError();
      return {
        token: 't',
        endpoint: 'http://localhost:8080',
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        features: { bank_reconciliation: !readOnly },
        serverTime: new Date().toISOString(),
        minimumAppVersion: null,
        ...(readOnly === undefined ? {} : { readOnly }),
      };
    },
    announcements: async () => news,
    syncDecisions: async () => ({ decisions: [] }),
  }) as unknown as StationApi;

/** The app after a start: a new object on the same database file. */
const start = () => createPowerSyncLocal(api());
const until = (local: LocalSync, holds: (snapshot: SyncSnapshot) => boolean) =>
  new Promise<SyncSnapshot>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The snapshot never said so')), 3_000);
    const stop = local.watch((snapshot) => {
      if (!holds(snapshot)) return;
      clearTimeout(timer);
      setTimeout(() => stop(), 0);
      resolve(snapshot);
    });
  });
const now = (local: LocalSync) => until(local, () => true);
const openShift = (local: LocalSync) =>
  local.save(
    'shifts',
    {
      attendant_id: USER,
      mode: 'per_transaction',
      status: 'open',
      opened_at: new Date().toISOString(),
      nozzles: '[]',
    },
    USER,
  );
const openTill = (local: LocalSync) => local.save('till_sessions', { cashier_id: USER }, USER);

beforeEach(() => {
  forgetFiles();
  readOnly = false;
  offline = false;
  news = [];
  lost = false;
  sent = [];
});

describe('BR-SUB-03 a read-only business on the phone', () => {
  it('BR-SUB-09 tells the server what it has kept, never what it only asked for', async () => {
    const local = start();
    await local.connect(device, session);
    readOnly = true;
    lost = true;
    await local.connect(device, session);
    lost = false;
    // The answer was lost, so the shift may still be opened, and the server hears that nothing was kept.
    await openShift(local);
    await local.connect(device, session);
    expect(sent.at(-1)).toEqual({ readOnly: false, features: { bank_reconciliation: true } });
    await expect(openShift(local)).rejects.toBeInstanceOf(ReadOnlyError);
    await local.connect(device, session);
    expect(sent.at(-1)).toEqual({ readOnly: true, features: { bank_reconciliation: false } });
  });

  it('BR-SUB-03 opens no shift or till once told, and says so', async () => {
    const local = start();
    await local.connect(device, session);
    await openShift(local);
    readOnly = true;
    await local.connect(device, session);
    expect((await now(local)).readOnly).toBe(true);
    await expect(openShift(local)).rejects.toBeInstanceOf(ReadOnlyError);
    await expect(openTill(local)).rejects.toBeInstanceOf(ReadOnlyError);
  });

  it('BR-SUB-03 goes on recording what is allowed, and drops nothing that waits for upload', async () => {
    const local = start();
    await local.connect(device, session);
    await openShift(local);
    readOnly = true;
    await local.connect(device, session);
    const at = new Date().toISOString();
    await local.save(
      'fuel_sales',
      { shift_id: 's', quantity_milli: '1000', amount_kobo: '100', method: 'cash', sold_at: at },
      USER,
    );
    await local.save(
      'shift_closings',
      {
        shift_id: 's',
        nozzles: '[]',
        expected_sales_kobo: '100',
        expected_cash_kobo: '100',
        declared_cash_kobo: '100',
        variance_kobo: '0',
        band: 'automatic',
        declared_at: at,
        created_by: USER,
      },
      USER,
    );
    await local.save('dips', { tank_id: 't' }, USER);
    await local.save('expenses', { amount_kobo: '100' }, USER);
    await local.save('mart_sales', { till_session_id: 't' }, USER);
    await local.save('till_closings', { till_session_id: 't' }, USER);
    expect((await now(local)).pending).toBe(7);
  });

  it('BR-SUB-03 stays read-only offline and after a restart', async () => {
    readOnly = true;
    await start().connect(device, session);
    offline = true;
    const again = start();
    expect((await now(again)).readOnly).toBe(true);
    await again.connect(device, session);
    expect((await now(again)).readOnly).toBe(true);
    await expect(openShift(again)).rejects.toBeInstanceOf(ReadOnlyError);
  });

  it('BR-SUB-03 opens again at the next sync after paying, for the same session', async () => {
    readOnly = true;
    const local = start();
    await local.connect(device, session);
    readOnly = false;
    await local.connect(device, session);
    expect((await now(local)).readOnly).toBe(false);
    await openShift(local);
    await openTill(local);
  });

  it('BR-SUB-09 a phone that was never told, or has an older server, is not stopped', async () => {
    const local = start();
    expect((await now(local)).readOnly).toBe(false);
    readOnly = undefined;
    await local.connect(device, session);
    await openShift(local);
  });

  it('DEV-02 a wiped phone forgets it', async () => {
    readOnly = true;
    const local = start();
    await local.connect(device, session);
    await local.wipe(null);
    expect((await now(local)).readOnly).toBe(false);
  });
});

describe('ADM-08 announcements on the phone', () => {
  const each = (id: string, endsAt = '2099-01-01T00:00:00.000Z'): Announcement => ({
    id,
    kind: 'banner',
    title: `Title ${id}`,
    body: 'Body',
    endsAt,
  });
  const at = new Date('2027-01-01T12:00:00Z');

  it('ADM-08 keeps them offline, puts one away for one person only, and remembers it', async () => {
    news = [each('a'), each('b')];
    const local = start();
    await local.connect(device, session);
    const first = await until(local, (snapshot) => snapshot.announcements.length === 2);
    expect(announcementFor(first.announcements, USER, at)?.id).toBe('a');
    await local.putAway('a', USER);
    offline = true;
    const { announcements } = await now(start());
    expect(announcementFor(announcements, USER, at)?.id).toBe('b');
    expect(announcementFor(announcements, OTHER, at)?.id).toBe('a');
  });

  it('ADM-08 a stopped one leaves the phone at the next sync, and an ended one is not shown offline', async () => {
    news = [each('a'), each('b', '2027-01-01T11:00:00.000Z')];
    const local = start();
    await local.connect(device, session);
    await until(local, (snapshot) => snapshot.announcements.length === 2);
    news = [news[1]!];
    await local.connect(device, session);
    const left = await until(local, (snapshot) => snapshot.announcements.length === 1);
    expect(announcementFor(left.announcements, USER, at)).toBeNull();
  });
});
