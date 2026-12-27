import { useEffect, useState } from 'react';
import type { CalibrationRow } from '@dip-ledger/domain';
import { inOrder } from '../sync/in-order';
import { syncedTime } from '../sync/station-setup';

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

export interface WetStockSnapshot {
  /** This device's station; null before the first download. */
  stationId: string | null;
  /** The station's tanks, archived ones last. */
  tanks: TankState[];
  /** The station's dips that are still on the device, newest first. */
  dips: DipState[];
}

export const EMPTY_WET_STOCK: WetStockSnapshot = { stationId: null, tanks: [], dips: [] };

/** The tables whose change reads the wet stock again. */
export const WET_STOCK_WATCHED = [
  'ps_crud',
  'stations',
  'tanks',
  'tank_calibration_rows',
  'products',
  'dips',
];

export interface WetStockStore {
  /** Calls `onChange` now and whenever the snapshot changes; returns the unsubscribe. */
  watch(onChange: (snapshot: WetStockSnapshot) => void): () => void;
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
  const [here] = await db.getAll<{ id: string }>('SELECT id FROM stations LIMIT 1');
  if (!here) return EMPTY_WET_STOCK;
  const stationId = here.id;
  const [tankRows, chartRows, dipRows] = await Promise.all([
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
  ]);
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
  };
}

export function sqliteWetStockStore(db: WetStockDb): WetStockStore {
  return {
    watch(onChange) {
      let live = true;
      const emit = inOrder(
        () => readWetStock(db).catch(() => EMPTY_WET_STOCK),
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
  };
  return store;
}

/** The store's snapshot, kept current; the empty one where there is no store (older tests and previews). */
export function useWetStock(store: WetStockStore | undefined): WetStockSnapshot {
  const [snapshot, setSnapshot] = useState<WetStockSnapshot>(EMPTY_WET_STOCK);
  useEffect(() => (store ? store.watch(setSnapshot) : undefined), [store]);
  return snapshot;
}
