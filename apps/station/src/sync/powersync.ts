import {
  column,
  PowerSyncDatabase,
  Schema,
  Table,
  type AbstractPowerSyncDatabase,
  type PowerSyncBackendConnector,
} from '@powersync/react-native';
import { CREATOR_CHANGED, FROM_REVOKED_DEVICE, type RegisteredDevice } from '@dip-ledger/contracts';
import {
  appVersionSupported,
  correctedTime,
  DEFAULT_TRADING_DAY_START,
  DEFAULT_VARIANCE_THRESHOLDS,
} from '@dip-ledger/domain';
import type { StaffSession, StationApi } from '../api';
import { NetworkError, updateRequiredBy } from '../api';
import { APP_VERSION } from '../app-version';
import type { LocalSync, PeopleListener, SyncSnapshot } from './local-sync';
import { reachesServer } from './server-reach';
import { EMPTY_SNAPSHOT } from './local-sync';
import { fetchTokenAndClock } from './clock';
import { readDeviceStatus } from './device-status';
import { newId } from './ids';
import { inboxItems, type NotificationRow } from './notifications';
import { COUNT_COLUMN_NAMES, WRITABLE } from './writable';
import { renewUploadTarget } from './upload-target';
import { inOrder } from './in-order';
import {
  assertMayStart,
  putAway,
  readAnnouncements,
  rememberAnnouncements,
  rememberEntitlements,
  rememberPeopleKept,
  storedAnswer,
  updateNeeded,
} from './from-dip-ledger';
import {
  fuelPrices,
  pumpStates,
  type NozzleRow,
  type PriceRow,
  type ProductRow,
  type PumpEventRow,
  type PumpRow,
} from './station-setup';
import {
  reportStates,
  terminalStates,
  type SegmentRow,
  type SyncedClosingRow,
  type TerminalRow,
} from './reports';
import {
  knownShifts,
  nozzleStates,
  workingShifts,
  type PumpTestRow,
  type ReadingRow,
  type ResetRow,
  type ClosingRow,
  type CountRow,
  type DecisionRow,
  type RecordingMode,
  type SaleRow,
  type ShiftNozzleLink,
  type ShiftNozzleRow,
  type ShiftRow,
  type VoidRow,
} from './shifts';
import { SYNC_NOW_TIMEOUT_MS, watchSyncAttempt, type SyncResult } from './sync-now';
import { createUploads, laterOf, type QueuedBatch, type UploadStore } from './uploads';
import { insertStatement, newMetadata, settleHeld, type AttentionItem } from './outbox';
import { MART_TABLES } from './mart-tables';
import { readShopTakings, withShopReports } from '../till/shop-takings';
import { readShopTills, rememberShopTills } from '../till/shop-tills';
import { rememberTillDevice, sqliteTillStore } from '../till/till-store';
import { LOGO_TABLES, sqliteBusinessLogo } from '../business-logo';
import { TILL_LOCAL_TABLES } from '../till/till-tables';
import { WET_STOCK_TABLES } from '../wet-stock/wet-stock-tables';
import { sqliteWetStockStore } from '../wet-stock/wet-stock-store';
import { STOCK_TABLES } from '../stock/stock-tables';
import { rememberDrums, sqliteStockStore } from '../stock/stock-store';
import { PHOTO_TABLES } from '../photos/photo-tables';
import { EXPENSE_TABLES } from '../expenses/expense-tables';
import { sqliteExpenseStore } from '../expenses/expense-store';
import { sqlitePhotoStore } from '../photos/photo-store';
import { reportError } from '../report-error';

// DEV-03: the station app's on-device SQLite, kept in sync by PowerSync (ADR 0003). Synced tables
// mirror the streams in infra/powersync/sync-config.yaml; a column reaches the device only when it is
// listed in both. Tables the app writes are added with their module; each sets
// trackMetadata so a change carries who made it and when.

const tenants = new Table({
  name: column.text,
  logo: column.text,
  trading_day_start: column.text,
  currency_display: column.text,
  receipt_footer: column.text,
  device_idle_minutes: column.integer,
  variance_tier1_kobo: column.integer,
  variance_tier2_kobo: column.integer,
});

const stations = new Table({
  tenant_id: column.text,
  name: column.text,
  recording_mode: column.text,
  archived_at: column.text,
});

/** PLT-10: people deactivated in the business; they may not sign in here offline. */
const deactivated_staff = new Table(
  { tenant_id: column.text, user_id: column.text },
  { indexes: { user: ['user_id'] } },
);

// SET-01 to SET-13: station setup, the catalogue and prices. Amounts are read back as text, so they
// never pass through a floating-point number (BR-NUM-01).
const tanks = new Table({
  tenant_id: column.text,
  station_id: column.text,
  product_id: column.text,
  name: column.text,
  capacity_milli: column.integer,
  low_level_milli: column.integer,
  low_level_percent: column.integer,
  dead_stock_milli: column.integer,
  archived_at: column.text,
});
const tank_calibration_rows = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    tank_id: column.text,
    dip_mm: column.integer,
    volume_milli: column.integer,
  },
  { indexes: { tank: ['tank_id', 'dip_mm'] } },
);
const pumps = new Table({
  tenant_id: column.text,
  station_id: column.text,
  name: column.text,
  out_of_service_at: column.text,
  out_of_service_reason: column.text,
  service_changed_at: column.text,
  archived_at: column.text,
});
const nozzles = new Table({
  tenant_id: column.text,
  station_id: column.text,
  pump_id: column.text,
  tank_id: column.text,
  name: column.text,
  meter_reading: column.text,
  archived_at: column.text,
});
const products = new Table(
  {
    tenant_id: column.text,
    kind: column.text,
    name: column.text,
    unit: column.text,
    preset_key: column.text,
    category_id: column.text,
    brand: column.text,
    sku: column.text,
    vat_status: column.text,
    track_expiry: column.integer,
    archived_at: column.text,
  },
  { indexes: { kind: ['kind'] } },
);
const product_units = new Table(
  {
    tenant_id: column.text,
    product_id: column.text,
    name: column.text,
    factor_milli: column.integer,
    archived_at: column.text,
  },
  { indexes: { product: ['product_id'] } },
);
const product_variants = new Table(
  {
    tenant_id: column.text,
    product_id: column.text,
    size: column.text,
    grade: column.text,
    colour: column.text,
    archived_at: column.text,
  },
  { indexes: { product: ['product_id'] } },
);
const barcodes = new Table(
  {
    tenant_id: column.text,
    product_id: column.text,
    code: column.text,
  },
  { indexes: { code: ['code'] } },
);
const product_categories = new Table({
  tenant_id: column.text,
  name: column.text,
  archived_at: column.text,
});
const product_reorder_levels = new Table({
  tenant_id: column.text,
  station_id: column.text,
  product_id: column.text,
  level_milli: column.integer,
});
const prices = new Table(
  {
    tenant_id: column.text,
    product_id: column.text,
    unit_id: column.text,
    station_id: column.text,
    price_kobo: column.integer,
    effective_at: column.text,
    ends_at: column.text,
  },
  { indexes: { product: ['product_id'] } },
);

/** SET-06: written here and uploaded, never synced down: the server's answer is on the pump. */
const pump_service_events = new Table(
  { pump_id: column.text, out_of_service: column.integer, reason: column.text },
  { trackMetadata: true },
);

// SHF-01 to SHF-06: the station's open shifts. Written here, uploaded, and replaced by the server's copy
// when it comes down; a closed shift leaves the device. Amounts and quantities are kept as text.
const shifts = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    attendant_id: column.text,
    /** SHF-15: set by the server; empty until the shift has synced. */
    attendant_name: column.text,
    attendant_role: column.text,
    mode: column.text,
    status: column.text,
    opened_at: column.text,
    trading_day: column.text,
    /** Uploaded with the shift, as JSON. Never synced down: the server's copy is `shift_nozzles`. */
    nozzles: column.text,
  },
  { trackMetadata: true },
);
const shift_nozzles = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    shift_id: column.text,
    nozzle_id: column.text,
    product_id: column.text,
    opening_meter: column.text,
  },
  { indexes: { shift: ['shift_id'] } },
);
const fuel_sales = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    shift_id: column.text,
    nozzle_id: column.text,
    product_id: column.text,
    entered_as: column.text,
    quantity_milli: column.text,
    unit_price_kobo: column.text,
    amount_kobo: column.text,
    method: column.text,
    reference: column.text,
    sold_at: column.text,
  },
  { indexes: { shift: ['shift_id'] }, trackMetadata: true },
);
const fuel_sale_voids = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    shift_id: column.text,
    sale_id: column.text,
    reason: column.text,
    note: column.text,
    approved_by: column.text,
    voided_at: column.text,
  },
  { indexes: { sale: ['sale_id'] }, trackMetadata: true },
);

// BR-SHF-05, SHF-08: the meters at a price change, and pump tests. Entered here and by others at the station.
const shift_price_readings = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    shift_id: column.text,
    nozzle_id: column.text,
    effective_at: column.text,
    meter: column.text,
    read_at: column.text,
  },
  { trackMetadata: true },
);
const pump_tests = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    shift_id: column.text,
    nozzle_id: column.text,
    dispensed_milli: column.text,
    returned_milli: column.text,
    witness: column.text,
    /** SHF-08: uploaded with a test, never synced down; the server sets `witness` from it. */
    witness_staff_number: column.text,
    reverses_id: column.text,
    /** Uploaded with an entry that takes a test back; never synced down. */
    reason: column.text,
    tested_at: column.text,
  },
  { trackMetadata: true },
);
/** SET-05: meters replaced in the back office, for nozzles in an open shift. */
const meter_resets = new Table({
  tenant_id: column.text,
  station_id: column.text,
  nozzle_id: column.text,
  old_final: column.text,
  new_start: column.text,
  created_at: column.text,
});

/** SHF-10: a count of the cash. The money is text; what only the server needs is uploaded with it. */
const COUNT_COLUMNS = Object.fromEntries(COUNT_COLUMN_NAMES.map((name) => [name, column.text]));
/**
 * SHF-09: a closing. Written here with the count and `nozzles`; the server's copy (SHF-15) replaces that with
 * the columns below, and its figures are in shift_closing_segments.
 */
const shift_closings = new Table(
  {
    ...COUNT_COLUMNS,
    nozzles: column.text,
    tenant_id: column.text,
    station_id: column.text,
    version: column.integer,
    closed_at: column.text,
    late_price_reading: column.integer,
  },
  { trackMetadata: true },
);
/** SHF-15: what each nozzle sold at each price, as the server worked it out. */
const shift_closing_segments = new Table({
  tenant_id: column.text,
  station_id: column.text,
  shift_id: column.text,
  closing_id: column.text,
  nozzle_id: column.text,
  segment: column.integer,
  price_kobo: column.text,
  opening_meter: column.text,
  end_meter: column.text,
  returned_milli: column.text,
  sold_milli: column.text,
  value_kobo: column.text,
  estimated: column.integer,
});
/** SHF-13: a card terminal's end-of-day total. */
const terminal_totals = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    trading_day: column.text,
    shift_id: column.text,
    label: column.text,
    total_kobo: column.text,
    entered_at: column.text,
    /** ADR 0038: here until the server's copy comes, which has them in terminal_notes. */
    reason: column.text,
    entered_by_name: column.text,
  },
  { trackMetadata: true },
);
/** ADR 0038: who, why and "arrived late" for a total that replaced another, by the last sync token. Local only. */
const terminal_notes = new Table(
  { by_name: column.text, reason: column.text, late: column.integer },
  { localOnly: true },
);
const shift_declarations = new Table(
  {
    ...COUNT_COLUMNS,
    tenant_id: column.text,
    station_id: column.text,
    closing_id: column.text,
    attempt: column.integer,
  },
  { trackMetadata: true },
);
const shift_decisions = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    shift_id: column.text,
    declaration_id: column.text,
    decision: column.text,
    comment: column.text,
    decided_by_name: column.text,
    decided_at: column.text,
  },
  { trackMetadata: true },
);
/** SHF-01: who a manager can open a shift for. */
const station_attendants = new Table({
  tenant_id: column.text,
  station_id: column.text,
  user_id: column.text,
  name: column.text,
});

// NOT-01: the inbox of the person signed in, and what they read here or elsewhere.
const notifications = new Table({
  tenant_id: column.text,
  user_id: column.text,
  type: column.text,
  station_id: column.text,
  entity_type: column.text,
  entity_id: column.text,
  params: column.text,
  created_at: column.text,
});
const notification_reads = new Table(
  {
    tenant_id: column.text,
    user_id: column.text,
    notification_id: column.text,
    read_at: column.text,
  },
  { indexes: { notification: ['notification_id'] }, trackMetadata: true },
);

/** DEV-09: changes the server refused or held. Local only: never uploaded, cleared by a wipe. */
const needs_attention = new Table(
  {
    op_id: column.text,
    table_name: column.text,
    record_id: column.text,
    code: column.text,
    reason: column.text,
    created_at: column.text,
    created_by: column.text,
    data: column.text,
  },
  { localOnly: true },
);

/** DEV-04: the device clock's offset from server time at the last sync. One row; local only. */
const device_clock = new Table(
  { offset_ms: column.integer, checked_at: column.text },
  { localOnly: true },
);

/** DEV-06 (ADR 0010): when an upload made while nobody was signed in was last accepted. One row; local only. */
const signed_out_upload = new Table({ uploaded_at: column.text }, { localOnly: true });

/** BR-SUB-03: whether the business is read-only, by the last sync token. One row; local only. */
const subscription_state = new Table(
  { read_only: column.integer, features: column.text, minimum_app_version: column.text },
  { localOnly: true },
);
/** ROLE-05: which answer about the people of this device the app has kept. One row; local only. */
const people_kept = new Table({ people_at: column.text }, { localOnly: true });
/** ADM-08: what Dip Ledger announces, by the last sync, and who has put it away here; local only. */
const announcements = new Table(
  {
    position: column.integer,
    kind: column.text,
    title: column.text,
    body: column.text,
    ends_at: column.text,
  },
  { localOnly: true },
);
const announcements_put_away = new Table(
  { announcement_id: column.text, user_id: column.text },
  { localOnly: true },
);

export const schema = new Schema({
  tenants,
  stations,
  deactivated_staff,
  tanks,
  tank_calibration_rows,
  pumps,
  nozzles,
  products,
  product_units,
  product_variants,
  barcodes,
  product_categories,
  product_reorder_levels,
  prices,
  pump_service_events,
  shifts,
  shift_nozzles,
  fuel_sales,
  fuel_sale_voids,
  shift_price_readings,
  pump_tests,
  meter_resets,
  shift_closings,
  shift_closing_segments,
  shift_declarations,
  shift_decisions,
  terminal_totals,
  terminal_notes,
  station_attendants,
  notifications,
  notification_reads,
  needs_attention,
  device_clock,
  signed_out_upload,
  subscription_state,
  people_kept,
  announcements,
  announcements_put_away,
  ...MART_TABLES,
  ...TILL_LOCAL_TABLES,
  ...WET_STOCK_TABLES,
  ...STOCK_TABLES,
  ...PHOTO_TABLES,
  ...EXPENSE_TABLES,
  ...LOGO_TABLES,
});

const CLOCK_ROW = 'clock';
const SIGNED_OUT_ROW = 'signed-out';

/** Changes not uploaded yet. */
async function countPending(db: AbstractPowerSyncDatabase): Promise<number> {
  const [row] = await db.getAll<{ n: number }>('SELECT count(*) AS n FROM ps_crud');
  return row?.n ?? 0;
}

async function keepForAttention(db: AbstractPowerSyncDatabase, items: AttentionItem[]) {
  if (items.length === 0) return;
  await db.writeTransaction(async (tx) => {
    for (const item of items) {
      // Kept once, also when the app stopped between this and marking the batch done.
      await tx.execute('DELETE FROM needs_attention WHERE op_id = ?', [item.opId]);
      await tx.execute(
        `INSERT INTO needs_attention (id, op_id, table_name, record_id, code, reason, created_at, created_by, data)
         VALUES (uuid(), ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          item.opId,
          item.table,
          item.recordId,
          item.code,
          item.reason,
          item.createdAt,
          item.createdBy,
          item.data,
        ],
      );
    }
  });
}

/**
 * DEV-09: asks what managers decided about the changes listed here, and updates the device's list:
 * held ones approved or refused, and any a manager marked dealt with (CTO, 28 Dec 2026).
 * Asked at every sync token, so at each connect and every few minutes while online.
 */
async function refreshHeld(db: AbstractPowerSyncDatabase, api: StationApi, token: string) {
  // Held ones first, so a long list of refused ones never keeps a decision from arriving.
  const listed = await db.getAll<{ op_id: string }>(
    `SELECT op_id FROM needs_attention
     ORDER BY CASE WHEN code IN (?, ?) THEN 0 ELSE 1 END, created_at LIMIT 500`,
    [CREATOR_CHANGED, FROM_REVOKED_DEVICE],
  );
  if (listed.length === 0) return;
  const answer = await api.syncDecisions(
    token,
    listed.map((row) => row.op_id),
  );
  const { approved, refused, dealt } = settleHeld(answer.decisions);
  await db.writeTransaction(async (tx) => {
    for (const opId of [...approved, ...dealt]) {
      await tx.execute('DELETE FROM needs_attention WHERE op_id = ?', [opId]);
    }
    for (const item of refused) {
      await tx.execute('UPDATE needs_attention SET code = ?, reason = ? WHERE op_id = ?', [
        item.code,
        item.reason,
        item.opId,
      ]);
    }
  });
}

export function createPowerSyncLocal(api: StationApi): LocalSync {
  const db = new PowerSyncDatabase({ schema, database: { dbFilename: 'dipledger-station.db' } });
  let session: StaffSession | null = null;
  /** DEV-04: the last known clock offset; undefined until read from the local table. */
  let offsetMs: number | null | undefined;
  /** DEV-12: the minimum app version when this build is older. Worked out again at every token. */
  let updateRequired: string | null = null;
  /** ROLE-05: keeps what the people of this device may do; null while the app does not listen. */
  let keepPeople: PeopleListener | null = null;
  const knownOffset = async (): Promise<number | null> => {
    if (offsetMs === undefined) {
      const row = await db.getOptional<{ offset_ms: number }>(
        'SELECT offset_ms FROM device_clock WHERE id = ?',
        [CLOCK_ROW],
      );
      offsetMs = row?.offset_ms ?? null;
    }
    return offsetMs;
  };

  const store: UploadStore = {
    getCrudBatch: (limit) => db.getCrudBatch(limit) as Promise<QueuedBatch | null>,
    countPending: () => countPending(db),
    keepForAttention: (items) => keepForAttention(db, items),
    deviceStatus: (left) => readDeviceStatus(left),
    uploadedSignedOut: (at) =>
      db.writeTransaction(async (tx) => {
        await tx.execute('DELETE FROM signed_out_upload WHERE id = ?', [SIGNED_OUT_ROW]);
        await tx.execute('INSERT INTO signed_out_upload (id, uploaded_at) VALUES (?, ?)', [
          SIGNED_OUT_ROW,
          at.toISOString(),
        ]);
      }),
  };
  const uploads = createUploads(store, api);
  /** DEV-06: stops the uploads made while nobody is signed in; null while they are not running. */
  let stopSignedOut: (() => Promise<void>) | null = null;
  const endSignedOut = () => {
    const stop = stopSignedOut;
    stopSignedOut = null;
    return stop ? stop() : Promise.resolve();
  };

  const connector: PowerSyncBackendConnector = {
    async fetchCredentials() {
      if (!session) return null;
      const sessionToken = session.token;
      const askedAt = Date.now();
      const { token, clockOffsetMs } = await fetchTokenAndClock(
        api,
        sessionToken,
        await readDeviceStatus(await countPending(db)),
        await storedAnswer(db),
      );
      offsetMs = clockOffsetMs;
      updateRequired = appVersionSupported(APP_VERSION, token.minimumAppVersion)
        ? null
        : token.minimumAppVersion;
      // Local-only tables are views with triggers: replace the row by deleting it first.
      await db.writeTransaction(async (tx) => {
        await tx.execute('DELETE FROM device_clock WHERE id = ?', [CLOCK_ROW]);
        await tx.execute('INSERT INTO device_clock (id, offset_ms, checked_at) VALUES (?, ?, ?)', [
          CLOCK_ROW,
          clockOffsetMs,
          token.serverTime,
        ]);
        await rememberEntitlements(tx, token);
        await rememberDrums(tx, token.drums);
        await rememberShopTills(tx, token.shopTills);
        // An older server says nothing: then nothing changes.
        if (token.terminalNotes) await tx.execute('DELETE FROM terminal_notes');
        for (const note of token.terminalNotes ?? [])
          await tx.execute(
            'INSERT INTO terminal_notes (id, by_name, reason, late) VALUES (?, ?, ?, ?)',
            [note.id, note.byName, note.reason, note.late ? 1 : 0],
          );
      });
      // POS-08: the device's receipt numbering and the VAT rates.
      await rememberTillDevice(db, token.mart);
      // ROLE-05: kept first, and only then said to be kept; what fails is asked for again with the next token.
      if (token.people && keepPeople)
        void keepPeople(token.people, askedAt)
          .then(() => rememberPeopleKept(db, token.serverTime))
          .catch((error: unknown) => reportError(error, 'sync.people'));
      // Never delays or fails the sync; the next token asks again.
      void refreshHeld(db, api, session.token).catch(() => undefined);
      void api
        .announcements(sessionToken)
        .then((shown) => rememberAnnouncements(db, shown))
        .catch(() => undefined);
      return { endpoint: token.endpoint, token: token.token };
    },
    async uploadData() {
      if (!session) throw new Error('no session');
      // DEV-12: a too old build keeps its queue; the server would refuse the upload as a whole.
      if (updateRequired) throw new Error('update required');
      try {
        // After any signed-out upload under way: one uploader at a time.
        await uploads.signedIn(session.token, session.userId);
      } catch (error) {
        updateRequired = updateRequiredBy(error);
        throw error;
      }
    },
  };

  /** DEV-06: the "Sync now" under way, so a second tap joins it. Sign-out or a wipe ends it. */
  let syncing: { result: Promise<SyncResult>; abort: AbortController } | null = null;

  /** Reconnecting is what makes PowerSync retry both the upload queue and the download at once. */
  const reconnectAndWait = async (signal: AbortSignal): Promise<SyncResult> => {
    const check = watchSyncAttempt(Date.now());
    let result: SyncResult | null = null;
    await db.disconnect();
    // Signed out while disconnecting: do not connect again. After a timeout it must still connect, or
    // automatic sync would stay off.
    if (!session) return 'failed';
    const ended = db.waitForStatus((status) => (result = check(status)) !== null, signal);
    await Promise.race([ended, db.connect(connector).then(() => ended)]);
    return result ?? 'failed';
  };

  const read = async (): Promise<SyncSnapshot> => {
    const status = db.currentStatus;
    const attention = await db.getAll<{
      op_id: string;
      table_name: string;
      record_id: string;
      code: string;
      reason: string;
      created_at: string;
      created_by: string;
      data: string;
    }>('SELECT * FROM needs_attention ORDER BY created_at');
    const station = await db.getOptional<{
      id: string;
      name: string;
      recording_mode: string | null;
    }>('SELECT id, name, recording_mode FROM stations LIMIT 1');
    const clock = await db.getOptional<{ offset_ms: number }>(
      'SELECT offset_ms FROM device_clock WHERE id = ?',
      [CLOCK_ROW],
    );
    const signedOutUpload = await db.getOptional<{ uploaded_at: string }>(
      'SELECT uploaded_at FROM signed_out_upload WHERE id = ?',
      [SIGNED_OUT_ROW],
    );
    const told = await storedAnswer(db);
    const openTills = await db.getAll<{ cashier_id: string; shift_id: string | null }>(
      `SELECT cashier_id, shift_id FROM till_sessions WHERE ifnull(status, 'open') <> 'closed'`,
    );
    // SET-10: fuel only; mart prices are looked up when needed, not held in every snapshot.
    const fuel = await db.getAll<ProductRow>(
      `SELECT id, name, unit FROM products WHERE kind = 'fuel' AND archived_at IS NULL ORDER BY name`,
    );
    const priceRows = await db.getAll<PriceRow>(
      `SELECT product_id, station_id, CAST(price_kobo AS TEXT) AS price_kobo, effective_at, ends_at
         FROM prices
        WHERE unit_id IS NULL AND product_id IN (SELECT id FROM products WHERE kind = 'fuel')`,
    );
    const pumpRows = await db.getAll<PumpRow>(
      `SELECT id, name, out_of_service_at, out_of_service_reason
         FROM pumps WHERE archived_at IS NULL ORDER BY name`,
    );
    const nozzleRows = await db.getAll<NozzleRow>(
      'SELECT pump_id, name FROM nozzles WHERE archived_at IS NULL ORDER BY name',
    );
    const pumpEvents = await db.getAll<PumpEventRow>(
      'SELECT pump_id, out_of_service, reason FROM pump_service_events ORDER BY id',
    );
    const pumps = pumpStates(pumpRows, nozzleRows, pumpEvents);
    const shiftNozzleRows = await db.getAll<ShiftNozzleRow>(
      `SELECT n.id, n.name, n.pump_id, n.meter_reading, p.name AS pump_name,
              t.product_id, f.name AS product_name, f.unit
         FROM nozzles n
         JOIN pumps p ON p.id = n.pump_id
         JOIN tanks t ON t.id = n.tank_id
         JOIN products f ON f.id = t.product_id
        WHERE n.archived_at IS NULL AND p.archived_at IS NULL
        ORDER BY p.name, n.name`,
    );
    const shiftRows = await db.getAll<ShiftRow>(
      'SELECT id, attendant_id, attendant_name, attendant_role, mode, status, opened_at, trading_day, nozzles FROM shifts',
    );
    const shiftLinks = await db.getAll<ShiftNozzleLink>(
      'SELECT shift_id, nozzle_id, opening_meter FROM shift_nozzles',
    );
    const saleRows = await db.getAll<SaleRow>(
      `SELECT id, shift_id, nozzle_id, product_id, quantity_milli, amount_kobo, method, reference, sold_at
         FROM fuel_sales`,
    );
    const voidRows = await db.getAll<VoidRow>('SELECT sale_id, reason FROM fuel_sale_voids');
    const readings = await db.getAll<ReadingRow>(
      'SELECT shift_id, nozzle_id, effective_at, meter, read_at FROM shift_price_readings',
    );
    const tests = await db.getAll<PumpTestRow>(
      `SELECT id, shift_id, nozzle_id, dispensed_milli, returned_milli, witness, witness_staff_number,
              reverses_id, tested_at
         FROM pump_tests`,
    );
    const resets = await db.getAll<ResetRow>(
      'SELECT nozzle_id, old_final, new_start, created_at FROM meter_resets',
    );
    const countColumns = `id, shift_id, card_kobo, transfer_kobo, expected_sales_kobo, expected_cash_kobo,
      declared_cash_kobo, variance_kobo, band, created_by, declared_at, petty_cash_kobo`;
    const closings = await db.getAll<ClosingRow>(
      `SELECT ${countColumns}, 1 AS attempt, NULL AS version, nozzles FROM shift_closings
        WHERE nozzles IS NOT NULL ORDER BY declared_at`,
    );
    const counts = await db.getAll<CountRow>(
      `SELECT ${countColumns}, attempt,
              (SELECT version FROM shift_closings c WHERE c.id = shift_declarations.closing_id) AS version
         FROM shift_declarations ORDER BY declared_at`,
    );
    const decisions = await db.getAll<DecisionRow>(
      'SELECT declaration_id, decision, comment, decided_by_name FROM shift_decisions',
    );
    const syncedClosings = await db.getAll<SyncedClosingRow>(
      `SELECT id, shift_id, version, closed_at, late_price_reading
         FROM shift_closings WHERE nozzles IS NULL`,
    );
    const segments = await db.getAll<SegmentRow>(
      `SELECT closing_id, nozzle_id, segment, opening_meter, price_kobo, end_meter, returned_milli,
              sold_milli, value_kobo, estimated
         FROM shift_closing_segments`,
    );
    const terminals = await db.getAll<TerminalRow>(
      `SELECT t.shift_id, t.trading_day, t.label, t.total_kobo, t.entered_at, COALESCE(t.reason, n.reason) AS reason,
              COALESCE(t.entered_by_name, n.by_name) AS by_name, n.late
         FROM terminal_totals t LEFT JOIN terminal_notes n ON n.id = t.id`,
    );
    const limits = await db.getOptional<{
      tier1: string | null;
      tier2: string | null;
      day_start: string | null;
    }>(
      `SELECT CAST(variance_tier1_kobo AS TEXT) AS tier1, CAST(variance_tier2_kobo AS TEXT) AS tier2,
              trading_day_start AS day_start
         FROM tenants LIMIT 1`,
    );
    const attendants = (
      await db.getAll<{ user_id: string; name: string }>(
        'SELECT user_id, name FROM station_attendants ORDER BY name',
      )
    ).map((row) => ({ userId: row.user_id, name: row.name }));
    const notificationRows = await db.getAll<NotificationRow>(
      `SELECT id, user_id, type, entity_id, params, created_at,
              EXISTS (SELECT 1 FROM notification_reads r WHERE r.notification_id = notifications.id) AS is_read
         FROM notifications ORDER BY created_at DESC LIMIT 100`,
    );
    const fuelProducts = fuelPrices(fuel, priceRows);
    const nozzles = nozzleStates(shiftNozzleRows, pumps, closings);
    const tradingDayStart = limits?.day_start ?? DEFAULT_TRADING_DAY_START;
    const shifts = knownShifts(
      shiftRows,
      shiftLinks,
      saleRows,
      voidRows,
      attendants,
      { closings, counts, decisions },
      { readings, tests, resets },
    );
    return withShopReports(await readShopTakings(db), {
      // DEV-06 (CTO, 1 Jan 2027): never "Online" while the server cannot be reached.
      connected: reachesServer(status, updateRequired !== null),
      syncing: status.uploading || status.downloading,
      // DEV-06: an upload made while nobody was signed in is a sync too, as people see it.
      lastSyncedAt: laterOf(
        status.lastSyncedAt?.toISOString() ?? null,
        signedOutUpload?.uploaded_at ?? null,
      ),
      pending: await countPending(db),
      attention: attention.map((row) => ({
        opId: row.op_id,
        table: row.table_name,
        recordId: row.record_id,
        code: row.code,
        reason: row.reason,
        createdAt: row.created_at,
        createdBy: row.created_by,
        data: row.data,
      })),
      stationName: station?.name ?? null,
      clockOffsetMs: clock?.offset_ms ?? null,
      updateRequired: updateRequired ?? (await updateNeeded(db)),
      readOnly: told.readOnly,
      features: told.features,
      openTills: openTills.map((till) => ({ cashierId: till.cashier_id, shiftId: till.shift_id })),
      announcements: await readAnnouncements(db),
      fuel: fuelProducts,
      pumps,
      recordingMode: (station?.recording_mode ?? null) as RecordingMode | null,
      nozzles,
      varianceLimits:
        limits?.tier1 && limits.tier2
          ? { tier1Kobo: BigInt(limits.tier1), tier2Kobo: BigInt(limits.tier2) }
          : DEFAULT_VARIANCE_THRESHOLDS,
      shifts: workingShifts(shifts),
      attendants,
      reports: reportStates(
        shifts,
        { closings, synced: syncedClosings, segments },
        {
          id: station?.id ?? '',
          nozzles,
          prices: fuelProducts.flatMap(({ prices }) => prices),
          tradingDayStart,
        },
      ),
      terminals: terminalStates(terminals),
      shopTills: await readShopTills(db, tradingDayStart),
      inbox: inboxItems(notificationRows),
      tradingDayStart,
    });
  };

  return {
    till: sqliteTillStore(db),
    wetStock: sqliteWetStockStore(db),
    stock: sqliteStockStore(db),
    photos: sqlitePhotoStore(db),
    expenses: sqliteExpenseStore(db),
    logo: sqliteBusinessLogo(db),
    async connect(_device: RegisteredDevice, next: StaffSession) {
      session = next;
      // DEV-06: signed-out uploads end; one under way finishes before this person's upload starts.
      void endSignedOut();
      // A shared device: the last person's upload must not hold back this person's downloads.
      await db.writeTransaction((tx) => renewUploadTarget(tx));
      await db.connect(connector);
    },
    async syncNow() {
      if (!session) return 'failed';
      if (syncing) return syncing.result;
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), SYNC_NOW_TIMEOUT_MS);
      // The limit holds even while a request hangs: connecting carries on behind it.
      const stopped = new Promise<SyncResult>((resolve) =>
        abort.signal.addEventListener('abort', () => resolve('failed'), { once: true }),
      );
      const result = Promise.race([reconnectAndWait(abort.signal), stopped])
        .catch((): SyncResult => 'failed')
        .finally(() => {
          clearTimeout(timer);
          syncing = null;
        });
      syncing = { result, abort };
      return result;
    },
    async disconnect() {
      session = null;
      syncing?.abort.abort();
      await db.disconnect();
    },
    async save(table, values, createdBy) {
      const offset = await knownOffset();
      const now = new Date();
      // DEV-05: the record id and the change's opId are UUIDv7s made here, at corrected time.
      const at = correctedTime(now.getTime(), offset);
      const id = newId(at);
      const { sql, params } = insertStatement(
        WRITABLE,
        table,
        id,
        typeof values === 'function' ? values(new Date(at)) : values,
        newMetadata(createdBy, now, newId(at), offset),
      );
      // Committed to SQLite before this resolves (DEV-03).
      await db.writeTransaction(async (tx) => {
        // BR-SUB-03, BIL-08: read here too, as a token may have come while the form was open.
        assertMayStart(table, await storedAnswer(tx));
        await tx.execute(sql, params);
      });
      return id;
    },
    onPeople(listener) {
      keepPeople = listener;
      return () => {
        if (keepPeople === listener) keepPeople = null;
      };
    },
    putAway: (announcementId, userId) => putAway(db, announcementId, userId),
    async isDeactivated(userId) {
      const row = await db.getOptional(
        'SELECT id FROM deactivated_staff WHERE user_id = ? LIMIT 1',
        [userId],
      );
      return row !== null;
    },
    uploadWhileSignedOut(device, onRemoved) {
      void endSignedOut();
      const stop = uploads.whileSignedOut(device.credential, {
        onRevoked: onRemoved,
        mayUpload: () => !session && !updateRequired,
        onError(error) {
          updateRequired = updateRequiredBy(error) ?? updateRequired;
          reportError(error, 'sync.signed-out-upload');
          if (!(error instanceof NetworkError)) console.warn('Signed-out upload failed', error);
        },
      });
      stopSignedOut = stop;
      return () => {
        if (stopSignedOut === stop) void endSignedOut();
      };
    },
    async wipe(device) {
      session = null;
      syncing?.abort.abort();
      await endSignedOut();
      await db.disconnect();
      if (device) {
        try {
          await uploads.signedOut(device.credential);
        } catch (error) {
          // Offline or refused: the records cannot reach the server; they are cleared with the rest.
          reportError(error, 'sync.last-upload');
          if (!(error instanceof NetworkError)) console.warn('Last upload failed', error);
        }
      }
      await db.disconnectAndClear({ clearLocal: true });
      offsetMs = undefined;
      updateRequired = null;
    },
    watch(onChange) {
      let live = true;
      const emit = inOrder(
        () =>
          read().catch((error: unknown) => {
            reportError(error, 'sync.read');
            return EMPTY_SNAPSHOT;
          }),
        (snapshot) => {
          if (live) onChange(snapshot);
        },
      );
      emit();
      const stopStatus = db.registerListener({ statusChanged: emit });
      const abort = new AbortController();
      db.onChangeWithCallback(
        { onChange: emit },
        {
          tables: [
            'ps_crud',
            'needs_attention',
            'stations',
            'device_clock',
            'signed_out_upload',
            'subscription_state',
            'announcements',
            'announcements_put_away',
            'products',
            'prices',
            'pumps',
            'nozzles',
            'pump_service_events',
            'tanks',
            'shifts',
            'shift_nozzles',
            'fuel_sales',
            'fuel_sale_voids',
            'shift_price_readings',
            'pump_tests',
            'meter_resets',
            'shift_closings',
            'shift_closing_segments',
            'shift_declarations',
            'shift_decisions',
            'terminal_totals',
            'till_sessions',
            'till_closings',
            'shop_tills',
            'tenants',
            'station_attendants',
            'notifications',
            'notification_reads',
          ],
          signal: abort.signal,
        },
      );
      return () => {
        live = false;
        stopStatus();
        abort.abort();
      };
    },
  };
}
