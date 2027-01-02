import { useEffect, useState } from 'react';
import type { CalibrationRow } from '@dip-ledger/domain';
import { inOrder } from '../sync/in-order';
import { syncedTime } from '../sync/station-setup';
import { reportError } from '../error-reports';

// WET-01 to WET-13: the wet-stock screens' view of the device's database. It reads the synced tables
// itself, so the fuel screens' snapshot (sync/powersync.ts) stays as it is. What it writes goes through
// the device outbox like every other record (StationApp's save).

/** The smallest part of a PowerSync database the store uses, so tests can give their own. */
export interface WetStockDb {
  getAll<T>(sql: string, params?: unknown[]): Promise<T[]>;
  onChangeWithCallback(
    handler: { onChange: () => void },
    options: { tables: string[]; signal: AbortSignal },
  ): void;
  /** For the device's own delivery draft (a local-only table). */
  execute(sql: string, params?: unknown[]): Promise<unknown>;
}

export interface TankState {
  id: string;
  name: string;
  productId: string;
  productName: string;
  /** The product's unit: `litre`, or `kg` for LPG. */
  unit: string;
  capacityMilli: bigint;
  archived: boolean;
  /** SET-03: the tank's calibration chart; empty when it has none yet. */
  chart: CalibrationRow[];
}

export interface DipState {
  id: string;
  tankId: string;
  purpose: string;
  dipMm: number;
  waterMm: number | null;
  /** The server's figure once synced; this phone's preview until then. */
  volumeMilli: bigint | null;
  /** ISO time. */
  dippedAt: string;
  tradingDay: string;
  createdBy: string | null;
  /** Not yet uploaded. */
  pending: boolean;
}

/** BR-WET-04: a nozzle, to read its meter before and after a discharge into its tank. */
export interface NozzleState {
  id: string;
  name: string;
  pumpName: string;
  tankId: string;
  archived: boolean;
}

/** WET-03: a delivery still on the device. */
export interface DeliveryState {
  id: string;
  productId: string;
  waybillNo: string;
  supplier: string;
  waybillMilli: bigint | null;
  /** The server's figures once synced; this phone's preview until then. */
  receivedMilli: bigint | null;
  shortMilli: bigint | null;
  /** ISO time. */
  endedAt: string;
  tradingDay: string;
  pending: boolean;
}

/** WET-03: one tank of the delivery being received, with its dip before the discharge. */
export interface DraftTank {
  tankId: string;
  /** The `dips` row saved when the discharge started. */
  beforeDipId: string;
  beforeMm: number;
  /** Thousandths, as text. */
  beforeMilli: string;
  nothingSold: boolean;
  /** Each nozzle of the tank with its meter before the discharge. */
  meters: { nozzleId: string; before: string }[];
}

/** WET-03: the delivery being received on this device, kept until it is confirmed or cancelled. */
export interface DeliveryDraft {
  productId: string;
  depot: string;
  supplier: string;
  waybillNo: string;
  truckNo: string;
  driverName: string;
  sealNumbers: string;
  /** Thousandths, as text. */
  waybillMilli: string;
  /** ISO time the discharge started. */
  startedAt: string;
  tanks: DraftTank[];
}

/**
 * WET-13: another station's tank a transfer can go to (names only). Read live from the server while
 * online and never written to the device: DEV-08 keeps other stations' data off it.
 */
export interface TransferTarget {
  tankId: string;
  tankName: string;
  stationId: string;
  stationName: string;
  productId: string;
}

/** WET-13: a transfer sent from this station or to it, still on the device. */
export interface TransferState {
  id: string;
  /** Sent from this station; a transfer between two of its own tanks is both. */
  outgoing: boolean;
  incoming: boolean;
  /** Null for one made here that the server has not sent back yet: this station. */
  fromStationId: string | null;
  toStationId: string;
  /** Empty when the station or tank is another station's and its name is not known on the device. */
  fromStationName: string;
  fromTankId: string;
  fromTankName: string;
  toStationName: string;
  toTankId: string;
  toTankName: string;
  productId: string;
  /** The server's figure once synced; the sending phone's preview until then. */
  sentMilli: bigint | null;
  truckNo: string | null;
  driverName: string | null;
  /** ISO time. */
  sentAt: string;
  pending: boolean;
  /** Recorded at the receiving station; null while it is on its way. */
  arrival: { receivedMilli: bigint | null; arrivedAt: string; pending: boolean } | null;
}

export interface WetStockSnapshot {
  /** This device's station; null before the first download. */
  stationId: string | null;
  /** The station's tanks, archived ones last. */
  tanks: TankState[];
  /** The station's dips that are still on the device, newest first. */
  dips: DipState[];
  /** The station's nozzles, with the tank each draws from. */
  nozzles: NozzleState[];
  /** The station's deliveries that are still on the device, newest first. */
  deliveries: DeliveryState[];
  /** The delivery being received on this device, if any. */
  draft: DeliveryDraft | null;
  /** WET-13: transfers from and to this station still on the device, newest first. */
  transfers: TransferState[];
  /** WET-13: the business's other stations' tanks, once read from the server; see `withTargets`. */
  targets: TransferTarget[];
}

export const EMPTY_WET_STOCK: WetStockSnapshot = {
  stationId: null,
  tanks: [],
  dips: [],
  nozzles: [],
  deliveries: [],
  draft: null,
  transfers: [],
  targets: [],
};

/** The tables whose change reads the wet stock again. */
export const WET_STOCK_WATCHED = [
  'ps_crud',
  'stations',
  'tanks',
  'tank_calibration_rows',
  'products',
  'dips',
  'pumps',
  'nozzles',
  'deliveries',
  'delivery_drafts',
  'tank_transfers',
  'tank_transfer_arrivals',
];

export interface WetStockStore {
  /** Calls `onChange` now and whenever the snapshot changes; returns the unsubscribe. */
  watch(onChange: (snapshot: WetStockSnapshot) => void): () => void;
  /** WET-03: keeps the delivery being received, or forgets it (null) once confirmed or cancelled. */
  saveDraft(draft: DeliveryDraft | null): Promise<void>;
}

const big = (value: unknown): bigint | null => {
  if (value === null || value === undefined || value === '') return null;
  try {
    return BigInt(value as string | number);
  } catch {
    return null;
  }
};

interface TankRow {
  id: string;
  name: string;
  product_id: string;
  product_name: string | null;
  unit: string | null;
  capacity: string | null;
  archived_at: string | null;
}
interface ChartRow {
  tank_id: string;
  dip_mm: number;
  volume: string;
}
interface NozzleRow {
  id: string;
  name: string;
  pump_name: string | null;
  tank_id: string;
  archived_at: string | null;
}
interface DeliveryRow {
  id: string;
  product_id: string;
  waybill_no: string;
  supplier: string;
  waybill_milli: string | null;
  received_milli: string | null;
  short_milli: string | null;
  discharge_ended_at: string | null;
  trading_day: string | null;
  pending: number;
}

/** The draft as saved; null when there is none or it can't be read. */
function draftOf(text: string | undefined): DeliveryDraft | null {
  if (!text) return null;
  try {
    const draft = JSON.parse(text) as DeliveryDraft;
    return Array.isArray(draft.tanks) ? draft : null;
  } catch {
    return null;
  }
}

interface TransferRow {
  id: string;
  station_id: string | null;
  to_station_id: string;
  from_tank_id: string;
  to_tank_id: string;
  product_id: string | null;
  sent_milli: string | null;
  truck_no: string | null;
  driver_name: string | null;
  sent_at: string | null;
  pending: number;
  arrival_id: string | null;
  received_milli: string | null;
  arrived_at: string | null;
  arrival_pending: number;
}

interface DipRow {
  id: string;
  tank_id: string;
  purpose: string;
  dip_mm: number;
  water_mm: number | null;
  volume_milli: string | null;
  dipped_at: string | null;
  trading_day: string | null;
  created_by: string | null;
  pending: number;
}

/** Reads the snapshot from the device's database. */
export async function readWetStock(db: WetStockDb): Promise<WetStockSnapshot> {
  // The device's own station: it downloads only that one (DEV-08).
  const [here] = await db.getAll<{ id: string; name: string | null }>(
    'SELECT id, name FROM stations LIMIT 1',
  );
  if (!here) return EMPTY_WET_STOCK;
  const stationId = here.id;
  const [tankRows, chartRows, dipRows, nozzleRows, deliveryRows, draftRows] = await Promise.all([
    db.getAll<TankRow>(
      `SELECT t.id, t.name, t.product_id, p.name AS product_name, p.unit,
              CAST(t.capacity_milli AS TEXT) AS capacity, t.archived_at
         FROM tanks t LEFT JOIN products p ON p.id = t.product_id
        WHERE t.station_id = ?
        ORDER BY t.archived_at IS NOT NULL, t.name`,
      [stationId],
    ),
    db.getAll<ChartRow>(
      `SELECT tank_id, dip_mm, CAST(volume_milli AS TEXT) AS volume
         FROM tank_calibration_rows WHERE station_id = ? ORDER BY tank_id, dip_mm`,
      [stationId],
    ),
    // A dip made here has no station until the server's copy comes down: it is found by its tank.
    db.getAll<DipRow>(
      `SELECT d.id, d.tank_id, d.purpose, d.dip_mm, d.water_mm, CAST(d.volume_milli AS TEXT) AS volume_milli,
              d.dipped_at, d.trading_day, d.created_by,
              EXISTS (SELECT 1 FROM ps_crud c WHERE c.data LIKE '%' || d.id || '%') AS pending
         FROM dips d
        WHERE d.tank_id IN (SELECT id FROM tanks WHERE station_id = ?)
        ORDER BY d.dipped_at DESC`,
      [stationId],
    ),
    db.getAll<NozzleRow>(
      `SELECT n.id, n.name, p.name AS pump_name, n.tank_id, n.archived_at
         FROM nozzles n LEFT JOIN pumps p ON p.id = n.pump_id
        WHERE n.station_id = ?
        ORDER BY p.name, n.name`,
      [stationId],
    ),
    db.getAll<DeliveryRow>(
      `SELECT d.id, d.product_id, d.waybill_no, d.supplier, CAST(d.waybill_milli AS TEXT) AS waybill_milli,
              CAST(d.received_milli AS TEXT) AS received_milli, CAST(d.short_milli AS TEXT) AS short_milli,
              d.discharge_ended_at, d.trading_day,
              EXISTS (SELECT 1 FROM ps_crud c WHERE c.data LIKE '%' || d.id || '%') AS pending
         FROM deliveries d
        WHERE d.station_id = ? OR d.station_id IS NULL
        ORDER BY d.discharge_ended_at DESC
        LIMIT 20`,
      [stationId],
    ),
    db.getAll<{ draft: string }>('SELECT draft FROM delivery_drafts LIMIT 1'),
  ]);
  // WET-13: a transfer made here has no station until the server's copy comes down.
  const transferRows = await db.getAll<TransferRow>(
    `SELECT t.id, t.station_id, t.to_station_id, t.from_tank_id, t.to_tank_id, t.product_id,
              CAST(t.sent_milli AS TEXT) AS sent_milli, t.truck_no, t.driver_name, t.sent_at,
              EXISTS (SELECT 1 FROM ps_crud c WHERE c.data LIKE '%' || t.id || '%') AS pending,
              a.id AS arrival_id, CAST(a.received_milli AS TEXT) AS received_milli, a.arrived_at,
              EXISTS (SELECT 1 FROM ps_crud c WHERE a.id IS NOT NULL AND c.data LIKE '%' || a.id || '%')
                AS arrival_pending
         FROM tank_transfers t LEFT JOIN tank_transfer_arrivals a ON a.transfer_id = t.id
        WHERE t.station_id = ? OR t.station_id IS NULL OR t.to_station_id = ?
        ORDER BY t.sent_at DESC
        LIMIT 20`,
    [stationId, stationId],
  );
  // Only this station's names are on the device; `withTargets` adds the others' when online.
  const stationName = (id: string | null) =>
    id === null || id === stationId ? (here.name ?? '') : '';
  const tankName = (id: string) => tankRows.find((row) => row.id === id)?.name ?? '';
  return {
    stationId,
    tanks: tankRows.map((row) => ({
      id: row.id,
      name: row.name,
      productId: row.product_id,
      productName: row.product_name ?? '',
      unit: row.unit ?? 'litre',
      capacityMilli: big(row.capacity) ?? 0n,
      archived: row.archived_at !== null,
      chart: chartRows
        .filter((chart) => chart.tank_id === row.id)
        .map((chart) => ({ dipMm: Number(chart.dip_mm), volumeMilli: big(chart.volume) ?? 0n })),
    })),
    dips: dipRows
      .filter((row) => row.dipped_at && row.trading_day)
      .map((row) => ({
        id: row.id,
        tankId: row.tank_id,
        purpose: row.purpose,
        dipMm: Number(row.dip_mm),
        waterMm: row.water_mm === null ? null : Number(row.water_mm),
        volumeMilli: big(row.volume_milli),
        dippedAt: syncedTime(row.dipped_at!).toISOString(),
        tradingDay: row.trading_day!,
        createdBy: row.created_by,
        pending: Boolean(row.pending),
      })),
    nozzles: nozzleRows.map((row) => ({
      id: row.id,
      name: row.name,
      pumpName: row.pump_name ?? '',
      tankId: row.tank_id,
      archived: row.archived_at !== null,
    })),
    deliveries: deliveryRows
      .filter((row) => row.discharge_ended_at && row.trading_day)
      .map((row) => ({
        id: row.id,
        productId: row.product_id,
        waybillNo: row.waybill_no,
        supplier: row.supplier,
        waybillMilli: big(row.waybill_milli),
        receivedMilli: big(row.received_milli),
        shortMilli: big(row.short_milli),
        endedAt: syncedTime(row.discharge_ended_at!).toISOString(),
        tradingDay: row.trading_day!,
        pending: Boolean(row.pending),
      })),
    draft: draftOf(draftRows[0]?.draft),
    transfers: transferRows
      .filter((row) => row.sent_at)
      .map((row) => ({
        id: row.id,
        outgoing: row.station_id === null || row.station_id === stationId,
        incoming: row.to_station_id === stationId,
        fromStationId: row.station_id,
        toStationId: row.to_station_id,
        fromStationName: stationName(row.station_id),
        fromTankId: row.from_tank_id,
        fromTankName: tankName(row.from_tank_id),
        toStationName: stationName(row.to_station_id),
        toTankId: row.to_tank_id,
        toTankName: tankName(row.to_tank_id),
        productId: row.product_id ?? '',
        sentMilli: big(row.sent_milli),
        truckNo: row.truck_no,
        driverName: row.driver_name,
        sentAt: syncedTime(row.sent_at!).toISOString(),
        pending: Boolean(row.pending),
        arrival:
          row.arrival_id && row.arrived_at
            ? {
                receivedMilli: big(row.received_milli),
                arrivedAt: syncedTime(row.arrived_at).toISOString(),
                pending: Boolean(row.arrival_pending),
              }
            : null,
      })),
    targets: [],
  };
}

/**
 * WET-13: the snapshot with the other stations' tanks read from the server, and their names on the
 * transfers that came from them or go to them.
 */
export function withTargets(
  snapshot: WetStockSnapshot,
  targets: readonly TransferTarget[],
): WetStockSnapshot {
  const station = (id: string | null, known: string) =>
    known || (targets.find((target) => target.stationId === id)?.stationName ?? '');
  const tank = (id: string, known: string) =>
    known || (targets.find((target) => target.tankId === id)?.tankName ?? '');
  return {
    ...snapshot,
    targets: [...targets],
    transfers: snapshot.transfers.map((transfer) => ({
      ...transfer,
      fromStationName: station(transfer.fromStationId, transfer.fromStationName),
      fromTankName: tank(transfer.fromTankId, transfer.fromTankName),
      toStationName: station(transfer.toStationId, transfer.toStationName),
      toTankName: tank(transfer.toTankId, transfer.toTankName),
    })),
  };
}

export function sqliteWetStockStore(db: WetStockDb): WetStockStore {
  return {
    watch(onChange) {
      let live = true;
      const emit = inOrder(
        () =>
          readWetStock(db).catch((error: unknown) => {
            reportError(error, 'wet-stock.read');
            return EMPTY_WET_STOCK;
          }),
        (snapshot) => {
          if (live) onChange(snapshot);
        },
      );
      emit();
      const abort = new AbortController();
      db.onChangeWithCallback(
        { onChange: emit },
        { tables: WET_STOCK_WATCHED, signal: abort.signal },
      );
      return () => {
        live = false;
        abort.abort();
      };
    },
    async saveDraft(draft) {
      // One draft a device: the delivery being received now.
      await db.execute('DELETE FROM delivery_drafts');
      if (draft)
        await db.execute('INSERT INTO delivery_drafts (id, draft, updated_at) VALUES (?, ?, ?)', [
          'current',
          JSON.stringify(draft),
          new Date().toISOString(),
        ]);
    },
  };
}

/** For tests and previews: keeps the wet stock in memory. */
export function memoryWetStockStore(initial: Partial<WetStockSnapshot> = {}) {
  let snapshot: WetStockSnapshot = { ...EMPTY_WET_STOCK, ...initial };
  const listeners = new Set<(snapshot: WetStockSnapshot) => void>();
  const store = {
    get snapshot() {
      return snapshot;
    },
    set(next: Partial<WetStockSnapshot>) {
      snapshot = { ...snapshot, ...next };
      listeners.forEach((listener) => listener(snapshot));
    },
    watch(onChange: (snapshot: WetStockSnapshot) => void) {
      listeners.add(onChange);
      onChange(snapshot);
      return () => {
        listeners.delete(onChange);
      };
    },
    async saveDraft(draft: DeliveryDraft | null) {
      store.set({ draft });
    },
  };
  return store;
}

/** The store's snapshot, kept current; the empty one where there is no store (older tests and previews). */
export function useWetStock(store: WetStockStore | undefined): WetStockSnapshot {
  const [snapshot, setSnapshot] = useState<WetStockSnapshot>(EMPTY_WET_STOCK);
  useEffect(() => (store ? store.watch(setSnapshot) : undefined), [store]);
  return snapshot;
}
