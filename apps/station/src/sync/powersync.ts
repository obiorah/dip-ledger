import {
  column,
  PowerSyncDatabase,
  Schema,
  Table,
  type AbstractPowerSyncDatabase,
  type PowerSyncBackendConnector,
} from '@powersync/react-native';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import { correctedTime } from '@dip-ledger/domain';
import type { StaffSession, StationApi } from '../api';
import { NetworkError } from '../api';
import type { LocalSync, SyncSnapshot } from './local-sync';
import { EMPTY_SNAPSHOT } from './local-sync';
import { fetchTokenAndClock } from './clock';
import { newId } from './ids';
import { inOrder } from './in-order';
import {
  fuelPrices,
  pumpStates,
  type NozzleRow,
  type PriceRow,
  type ProductRow,
  type PumpEventRow,
  type PumpRow,
} from './station-setup';
import { SYNC_NOW_TIMEOUT_MS, watchSyncAttempt, type SyncResult } from './sync-now';
import {
  attentionFrom,
  insertStatement,
  newMetadata,
  toUploadEntries,
  type AttentionItem,
  type QueuedChange,
} from './outbox';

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
});

const stations = new Table({
  tenant_id: column.text,
  name: column.text,
  archived_at: column.text,
});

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
  meter_reading: column.integer,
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

/** DEV-09: changes the server refused. Local only: never uploaded, cleared by a wipe. */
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

export const schema = new Schema({
  tenants,
  stations,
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
  needs_attention,
  device_clock,
});

const CLOCK_ROW = 'clock';

/** Tables the app may write, and their columns (checked by insertStatement). */
const WRITABLE: Record<string, readonly string[]> = {
  pump_service_events: ['pump_id', 'out_of_service', 'reason'],
};

const BATCH = 100;

async function keepForAttention(db: AbstractPowerSyncDatabase, items: AttentionItem[]) {
  if (items.length === 0) return;
  await db.writeTransaction(async (tx) => {
    for (const item of items) {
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
 * Uploads every queued change once. A refused change goes to "needs attention" before the batch is
 * marked done, so nothing is dropped (offline rule 6). A network failure throws and PowerSync
 * retries; the server makes the retry a no-op for changes it already has (DEV-05).
 */
async function uploadQueue(
  db: AbstractPowerSyncDatabase,
  api: StationApi,
  auth: { token: string } | { credential: string },
  fallbackCreator: string,
): Promise<{ deviceRevoked: boolean }> {
  for (;;) {
    const batch = await db.getCrudBatch(BATCH);
    if (!batch) return { deviceRevoked: false };
    const entries = toUploadEntries(
      batch.crud as unknown as QueuedChange[],
      fallbackCreator,
      new Date(),
    );
    const response = await api.syncUpload(auth, entries);
    await keepForAttention(db, attentionFrom(entries, response));
    await batch.complete();
    if (response.deviceRevoked) return { deviceRevoked: true };
  }
}

export function createPowerSyncLocal(api: StationApi): LocalSync {
  const db = new PowerSyncDatabase({ schema, database: { dbFilename: 'dipledger-station.db' } });
  let session: StaffSession | null = null;
  /** DEV-04: the last known clock offset; undefined until read from the local table. */
  let offsetMs: number | null | undefined;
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

  const connector: PowerSyncBackendConnector = {
    async fetchCredentials() {
      if (!session) return null;
      const { token, clockOffsetMs } = await fetchTokenAndClock(api, session.token);
      offsetMs = clockOffsetMs;
      // Local-only tables are views with triggers: replace the row by deleting it first.
      await db.writeTransaction(async (tx) => {
        await tx.execute('DELETE FROM device_clock WHERE id = ?', [CLOCK_ROW]);
        await tx.execute('INSERT INTO device_clock (id, offset_ms, checked_at) VALUES (?, ?, ?)', [
          CLOCK_ROW,
          clockOffsetMs,
          token.serverTime,
        ]);
      });
      return { endpoint: token.endpoint, token: token.token };
    },
    async uploadData(database) {
      if (!session) throw new Error('No one is signed in; uploads wait');
      await uploadQueue(database, api, { token: session.token }, session.userId);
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
    const [pending] = await db.getAll<{ n: number }>('SELECT count(*) AS n FROM ps_crud');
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
    const station = await db.getOptional<{ name: string }>('SELECT name FROM stations LIMIT 1');
    const clock = await db.getOptional<{ offset_ms: number }>(
      'SELECT offset_ms FROM device_clock WHERE id = ?',
      [CLOCK_ROW],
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
    return {
      connected: status.connected,
      syncing: status.uploading || status.downloading,
      lastSyncedAt: status.lastSyncedAt?.toISOString() ?? null,
      pending: pending?.n ?? 0,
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
      fuel: fuelPrices(fuel, priceRows),
      pumps: pumpStates(pumpRows, nozzleRows, pumpEvents),
    };
  };

  return {
    async connect(_device: RegisteredDevice, next: StaffSession) {
      session = next;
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
        values,
        newMetadata(createdBy, now, newId(at), offset),
      );
      // Committed to SQLite before this resolves (DEV-03).
      await db.writeTransaction((tx) => tx.execute(sql, params));
      return id;
    },
    async wipe(device) {
      session = null;
      syncing?.abort.abort();
      await db.disconnect();
      if (device) {
        try {
          await uploadQueue(db, api, { credential: device.credential }, '');
        } catch (error) {
          // Offline or refused: the records cannot reach the server; they are cleared with the rest.
          if (!(error instanceof NetworkError)) console.warn('Last upload failed', error);
        }
      }
      await db.disconnectAndClear({ clearLocal: true });
      offsetMs = undefined;
    },
    watch(onChange) {
      let live = true;
      const emit = inOrder(
        () => read().catch(() => EMPTY_SNAPSHOT),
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
            'products',
            'prices',
            'pumps',
            'nozzles',
            'pump_service_events',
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
