import type { BusinessLogo } from '../business-logo';
import type { DevicePerson, RegisteredDevice } from '@dip-ledger/contracts';
import {
  correctedTime,
  DEFAULT_TRADING_DAY_START,
  DEFAULT_VARIANCE_THRESHOLDS,
  type PriceRecord,
  type VarianceThresholds,
} from '@dip-ledger/domain';
import type { StaffSession } from '../api';
import type { AttentionItem } from './outbox';
import { newId } from './ids';
import type { InboxItem } from './notifications';
import type { ReportState, TerminalState } from './reports';
import type { AttendantState, NozzleState, RecordingMode, ShiftState } from './shifts';
import type { SyncResult } from './sync-now';
import { checkWritable } from './writable';
import { assertMayStart, type AnnouncementState } from './from-dip-ledger';
import type { ShopTill } from '../till/shop-tills';
import type { TillStore } from '../till/till-store';
import type { PhotoStore } from '../photos/photo-store';
import type { ExpenseStore } from '../expenses/expense-store';
import type { WetStockStore } from '../wet-stock/wet-stock-store';
import type { StockStore } from '../stock/stock-store';

// DEV-03: the station app's local database and its sync, as the screens see it. The real one is
// PowerSync on SQLite (powersync.ts); tests and previews use memoryLocalSync.

/** A fuel product's prices that can apply here, future ones included (SET-10, SET-11). */
export interface FuelPrices {
  productId: string;
  name: string;
  unit: string;
  prices: PriceRecord[];
}

/** SET-06: a pump at this station, with changes made here and not yet uploaded already shown. */
export interface PumpState {
  id: string;
  name: string;
  nozzles: string[];
  outOfService: boolean;
  reason: string | null;
}

/** The columns of a new record, or how to make them from when it is saved (server-corrected time). */
export type SaveValues =
  Readonly<Record<string, unknown>> | ((at: Date) => Readonly<Record<string, unknown>>);

export interface SyncSnapshot {
  /** The server can be reached now (reachesServer in server-reach.ts): connected, with no failed sync. */
  connected: boolean;
  /** DEV-06: uploading or downloading at this moment. */
  syncing: boolean;
  /** Last time a full download finished; null before the first. */
  lastSyncedAt: string | null;
  /** Changes saved on this device and not yet uploaded. */
  pending: number;
  /** DEV-09: changes the server refused, kept here for a manager. */
  attention: AttentionItem[];
  /** The station's name as synced to this device; null before the first download. */
  stationName: string | null;
  /** DEV-04: server time minus device time at the last sync, in ms; null before the first. */
  clockOffsetMs: number | null;
  /**
   * DEV-12: the oldest app version that may sync, when this build is older; changes then wait on the device
   * and nothing new comes in until the app is updated. Null when this build may sync, or before the first contact.
   */
  updateRequired: string | null;
  /** BR-SUB-03: the business is read-only, by the last sync token: no new shift or till. */
  readOnly: boolean;
  /** BIL-08: what the plan has and has not, by the last sync token; empty before the first. */
  features: Readonly<Record<string, boolean>>;
  /** POS-01, POS-12: the station's tills that are not closed on the server yet. */
  openTills: { cashierId: string; shiftId: string | null }[];
  /** ADM-08: what Dip Ledger announces, newest first, by the last sync. */
  announcements: AnnouncementState[];
  fuel: FuelPrices[];
  pumps: PumpState[];
  /** SET-04: how this station records sales; null before the first download. */
  recordingMode: RecordingMode | null;
  nozzles: NozzleState[];
  /** BR-SHF-08: the business's limits for a cash variance. */
  varianceLimits: VarianceThresholds;
  /** SHF-01, SHF-11: the station's open and waiting shifts, made here or downloaded. */
  shifts: ShiftState[];
  attendants: AttendantState[];
  /** SHF-15: closed and waiting shifts of the last trading days. */
  reports: ReportState[];
  /** SHF-13: every entry for the card terminals; the last one for a terminal counts. */
  terminals: TerminalState[];
  /** PRD-GAPS No. 112: the shop tills that were counted, with their card terminals. */
  shopTills: ShopTill[];
  /** NOT-01: the last notifications on this device, newest first. Show a person only their own. */
  inbox: InboxItem[];
  /** BR-NUM-04: when the business's trading day starts, such as "06:00". */
  tradingDayStart: string;
}

export const EMPTY_SNAPSHOT: SyncSnapshot = {
  connected: false,
  syncing: false,
  lastSyncedAt: null,
  pending: 0,
  attention: [],
  stationName: null,
  clockOffsetMs: null,
  updateRequired: null,
  readOnly: false,
  features: {},
  openTills: [],
  announcements: [],
  fuel: [],
  pumps: [],
  recordingMode: null,
  nozzles: [],
  varianceLimits: DEFAULT_VARIANCE_THRESHOLDS,
  shifts: [],
  attendants: [],
  reports: [],
  terminals: [],
  shopTills: [],
  inbox: [],
  tradingDayStart: DEFAULT_TRADING_DAY_START,
};

/**
 * ROLE-05: what the server says of everybody who has signed in on this device, asked for at `askedAt` by the
 * device's clock. Resolves once the app has kept it.
 */
export type PeopleListener = (people: readonly DevicePerson[], askedAt: number) => Promise<void>;

export interface LocalSync {
  /** Start syncing as this staff member on this device (uploads carry their session). */
  connect(device: RegisteredDevice, session: StaffSession): Promise<void>;
  /** Stop syncing; local data and queued changes stay. */
  disconnect(): Promise<void>;
  /**
   * DEV-06: upload and download now instead of waiting for the next automatic retry. Resolves when
   * a full sync completed, or could not; either way automatic sync carries on.
   */
  syncNow(): Promise<SyncResult>;
  /**
   * DEV-03: save one record on the device. Resolves only once it is committed to local SQLite, so
   * a screen that awaits it may confirm: the record survives the app being killed or the device
   * restarting, and uploads when there is a connection.
   * DEV-05: the record gets a new UUIDv7 id made on the device, which is returned.
   * BR-SUB-03: a new shift or till is refused with ReadOnlyError while the business is read-only.
   * BIL-08: and with NotInPlanError when the plan does not have it.
   */
  save(table: string, values: SaveValues, createdBy: string): Promise<string>;
  /**
   * DEV-06 (ADR 0010): while nobody is signed in, upload the queue with the device credential now
   * and every minute, as long as Android keeps the app running. Signing in ends it; so does the
   * returned stop. `onRemoved` is called when the server says the device was removed (DEV-02).
   */
  uploadWhileSignedOut(device: RegisteredDevice, onRemoved: () => void): () => void;
  /** ADM-08: this person has read an announcement and does not want to see it again on this device. */
  putAway(announcementId: string, userId: string): Promise<void>;
  /** ROLE-05: calls `listener` with every answer of the server about the people of this device. */
  onPeople?(listener: PeopleListener): () => void;
  /** PLT-10: whether this person was deactivated, by the list downloaded at the last sync. */
  isDeactivated(userId: string): Promise<boolean>;
  /**
   * DEV-02: the device was removed. Send what is queued one last time (the server keeps what was
   * made before removal for a manager), then delete every local table.
   */
  wipe(device: RegisteredDevice | null): Promise<void>;
  /** Calls `onChange` now and whenever the snapshot changes; returns the unsubscribe. */
  watch(onChange: (snapshot: SyncSnapshot) => void): () => void;
  /** POS-01 to POS-14: the mart till; missing where there is none (older tests and previews). */
  till?: TillStore;
  /** WET-01 to WET-13: tanks, dips and deliveries; missing where there is none (older tests and previews). */
  wetStock?: WetStockStore;
  /** INV-02 to INV-04: shop stock, orders and goods received; missing where there is none. */
  stock?: StockStore;
  /** NFR-22: photos of records, waiting to be sent; missing where there is none (older tests and previews). */
  photos?: PhotoStore;
  /** EXP1-01 to EXP1-06: expenses; missing where there is none (older tests and previews). */
  expenses?: ExpenseStore;
  /** NFR-25: the business's logo; missing where there is none (older tests and previews). */
  logo?: BusinessLogo;
}

/** For tests and previews: keeps everything in memory. */
export function memoryLocalSync(initial: Partial<SyncSnapshot> = {}): LocalSync & {
  saved: {
    table: string;
    id: string;
    values: Readonly<Record<string, unknown>>;
    createdBy: string;
  }[];
  connectedAs: string | null;
  /** User ids on the downloaded list of deactivated staff. */
  deactivated: Set<string>;
  wiped: number;
  /** DEV-06: the credential the signed-out uploads run with now; null while they do not run. */
  uploadingSignedOut: string | null;
  /** DEV-06: what the signed-out uploads were told to call when the device is removed. */
  onRemovedSignedOut: (() => void) | null;
  /** ROLE-05: what listens to the server's answers about the people of this device. */
  people: PeopleListener | null;
  /** What the next syncNow calls answer. */
  nextSync: () => Promise<SyncResult>;
  set(next: Partial<SyncSnapshot>): void;
} {
  let snapshot: SyncSnapshot = { ...EMPTY_SNAPSHOT, ...initial };
  const listeners = new Set<(snapshot: SyncSnapshot) => void>();
  const emit = () => listeners.forEach((listener) => listener(snapshot));
  const fake = {
    saved: [] as {
      table: string;
      id: string;
      values: Readonly<Record<string, unknown>>;
      createdBy: string;
    }[],
    connectedAs: null as string | null,
    deactivated: new Set<string>(),
    wiped: 0,
    uploadingSignedOut: null as string | null,
    onRemovedSignedOut: null as (() => void) | null,
    people: null as PeopleListener | null,
    onPeople(listener: PeopleListener) {
      fake.people = listener;
      return () => {
        if (fake.people === listener) fake.people = null;
      };
    },
    nextSync: async (): Promise<SyncResult> => 'synced',
    syncNow: () => fake.nextSync(),
    set(next: Partial<SyncSnapshot>) {
      snapshot = { ...snapshot, ...next };
      emit();
    },
    async connect(_device: RegisteredDevice, session: StaffSession) {
      fake.connectedAs = session.userId;
      fake.uploadingSignedOut = null;
    },
    uploadWhileSignedOut(device: RegisteredDevice, onRemoved: () => void) {
      fake.uploadingSignedOut = device.credential;
      fake.onRemovedSignedOut = onRemoved;
      return () => {
        if (fake.uploadingSignedOut === device.credential) fake.uploadingSignedOut = null;
      };
    },
    async disconnect() {
      fake.connectedAs = null;
    },
    async save(table: string, given: SaveValues, createdBy: string) {
      const id = newId();
      const at = new Date(correctedTime(Date.now(), snapshot.clockOffsetMs));
      const values = typeof given === 'function' ? given(at) : given;
      checkWritable(table, values);
      assertMayStart(table, snapshot);
      fake.saved.push({ table, id, values, createdBy });
      fake.set({ pending: snapshot.pending + 1 });
      return id;
    },
    async putAway(announcementId: string, userId: string) {
      fake.set({
        announcements: snapshot.announcements.map((each) =>
          each.id === announcementId ? { ...each, putAwayBy: [...each.putAwayBy, userId] } : each,
        ),
      });
    },
    isDeactivated: async (userId: string) => fake.deactivated.has(userId),
    async wipe() {
      fake.wiped += 1;
      fake.uploadingSignedOut = null;
      fake.connectedAs = null;
      fake.set({ ...EMPTY_SNAPSHOT });
    },
    watch(onChange: (snapshot: SyncSnapshot) => void) {
      listeners.add(onChange);
      onChange(snapshot);
      return () => listeners.delete(onChange);
    },
  };
  return fake;
}
