// RPT-10, RPT-11 (P1.7, ADR 0027): the daily stock record and the monthly summary for NMDPRA, per product, made of the
// tank days the Tanks page shows, and the log of what a station charged.
import { priceInForce, type PriceRecord } from './prices.js';

export type RecordColumnType = 'text' | 'day' | 'count' | 'quantity';
interface RecordColumn {
  key: string;
  label: string;
  type: RecordColumnType;
}

/** The columns of each table, in the order and with the names they have until a business changes them. */
export const STOCK_RECORD_COLUMNS = {
  daily: [
    { key: 'day', label: 'Date', type: 'day' },
    { key: 'product', label: 'Product', type: 'text' },
    { key: 'unit', label: 'Unit', type: 'text' },
    { key: 'opening', label: 'Opening stock', type: 'quantity' },
    { key: 'received', label: 'Received', type: 'quantity' },
    { key: 'waybills', label: 'Waybill', type: 'text' },
    { key: 'depots', label: 'Depot', type: 'text' },
    { key: 'moved', label: 'Moved in less out', type: 'quantity' },
    { key: 'sold', label: 'Sales', type: 'quantity' },
    { key: 'closing', label: 'Closing dip', type: 'quantity' },
    { key: 'variance', label: 'Variance', type: 'quantity' },
    { key: 'dips', label: 'Dips', type: 'text' },
  ],
  monthly: [
    { key: 'month', label: 'Period', type: 'text' },
    { key: 'product', label: 'Product', type: 'text' },
    { key: 'unit', label: 'Unit', type: 'text' },
    { key: 'opening', label: 'Opening stock', type: 'quantity' },
    { key: 'deliveries', label: 'Deliveries', type: 'count' },
    { key: 'received', label: 'Received', type: 'quantity' },
    { key: 'moved', label: 'Moved in less out', type: 'quantity' },
    { key: 'sold', label: 'Sales', type: 'quantity' },
    { key: 'closing', label: 'Closing dip', type: 'quantity' },
    { key: 'variance', label: 'Variance', type: 'quantity' },
    { key: 'noDip', label: 'Days without a dip', type: 'count' },
  ],
} as const satisfies Record<string, readonly RecordColumn[]>;

export type StockRecordTable = keyof typeof STOCK_RECORD_COLUMNS;
export const STOCK_RECORD_LABEL_MAX = 40;

export interface ChosenColumn {
  key: string;
  label: string;
  shown: boolean;
}
export interface StockRecordLayout {
  daily: ChosenColumn[];
  monthly: ChosenColumn[];
  /** The day of the calendar month on which a reporting month starts, 1 to 28. */
  monthStartDay: number;
}

/**
 * The business's layout over the columns there are: one it never saw is added at the end as it comes, one that is gone
 * is left out. So a column added later needs no change to what businesses saved.
 */
export function stockRecordLayout(saved: Partial<StockRecordLayout> | null): StockRecordLayout {
  const merge = (table: StockRecordTable): ChosenColumn[] => {
    const known = new Map<string, RecordColumn>(
      STOCK_RECORD_COLUMNS[table].map((column) => [column.key, column]),
    );
    const chosen = (saved?.[table] ?? []).filter((column) => known.delete(column.key));
    return [
      ...chosen,
      ...[...known.values()].map(({ key, label }) => ({ key, label, shown: true })),
    ];
  };
  return {
    daily: merge('daily'),
    monthly: merge('monthly'),
    monthStartDay: saved?.monthStartDay ?? 1,
  };
}

/** The columns to draw: those shown, in the chosen order, under the chosen names. */
export function shownColumns(table: StockRecordTable, layout: StockRecordLayout): RecordColumn[] {
  const type = new Map<string, RecordColumnType>(
    STOCK_RECORD_COLUMNS[table].map((column) => [column.key, column.type]),
  );
  return layout[table]
    .filter(({ shown }) => shown)
    .map(({ key, label }) => ({ key, label, type: type.get(key)! }));
}

/** One tank's day, as the Tanks page works it out. */
export interface RecordTankDay {
  tankName: string;
  openingMilli: bigint | null;
  receivedMilli: bigint;
  transfersInMilli: bigint;
  transfersOutMilli: bigint;
  soldMilli: bigint;
  closingMilli: bigint | null;
  varianceMilli: bigint | null;
}

export interface ProductDay {
  /** Null when a tank has no dip: a part of the stock is no stock, and an estimate is never shown as measured. */
  openingMilli: bigint | null;
  receivedMilli: bigint | null;
  movedMilli: bigint | null;
  soldMilli: bigint | null;
  closingMilli: bigint | null;
  varianceMilli: bigint | null;
  /** "Complete", or which dip is missing. */
  dips: string;
}

const sumOf = <T>(all: readonly T[], of: (each: T) => bigint) =>
  all.reduce((total, each) => total + of(each), 0n);
const sumOrNull = <T>(all: readonly T[], of: (each: T) => bigint | null): bigint | null => {
  let total = 0n;
  for (const each of all) {
    const value = of(each);
    if (value === null) return null;
    total += value;
  }
  return total;
};

/**
 * RPT-10: whether an archived tank still counts on a day (RPT-04 lists it on every day of the period). After the day it
 * was archived, nobody dips it, and that is no missing dip of the product; what was recorded then still counts.
 */
export function tankCounts(tank: RecordTankDay, day: string, archivedDay: string | null): boolean {
  if (archivedDay === null || day < archivedDay) return true;
  const recorded =
    tank.closingMilli !== null ||
    [tank.receivedMilli, tank.transfersInMilli, tank.transfersOutMilli, tank.soldMilli].some(
      (each) => each !== 0n,
    );
  return recorded || (day === archivedDay && tank.openingMilli !== null);
}

/** Nothing was dipped, received, moved or sold: then the day has no figure, which is not 0. */
const nothingRecorded = (tanks: readonly RecordTankDay[]) =>
  tanks.every(
    (tank) =>
      tank.openingMilli === null &&
      tank.closingMilli === null &&
      [tank.receivedMilli, tank.transfersInMilli, tank.transfersOutMilli, tank.soldMilli].every(
        (each) => each === 0n,
      ),
  );

/** RPT-10: a product's day over its tanks at a station. */
export function productDay(tanks: readonly RecordTankDay[]): ProductDay {
  if (tanks.length === 0)
    return {
      openingMilli: null,
      receivedMilli: null,
      movedMilli: null,
      soldMilli: null,
      closingMilli: null,
      varianceMilli: null,
      dips: 'No tank',
    };
  const without = (of: (tank: RecordTankDay) => bigint | null) =>
    tanks.filter((tank) => of(tank) === null).map((tank) => tank.tankName);
  const noOpening = without((tank) => tank.openingMilli);
  const noClosing = without((tank) => tank.closingMilli);
  const where = (names: string[]) =>
    names.length === tanks.length ? '' : ` (${names.join(', ')})`;
  const dips =
    noOpening.length === tanks.length && noClosing.length === tanks.length
      ? 'No dip'
      : [
          ...(noOpening.length > 0 ? [`No opening dip${where(noOpening)}`] : []),
          ...(noClosing.length > 0 ? [`No closing dip${where(noClosing)}`] : []),
        ].join(', ') || 'Complete';
  const nothing = nothingRecorded(tanks);
  return {
    openingMilli: sumOrNull(tanks, (tank) => tank.openingMilli),
    receivedMilli: nothing ? null : sumOf(tanks, (tank) => tank.receivedMilli),
    movedMilli: nothing
      ? null
      : sumOf(tanks, (tank) => tank.transfersInMilli - tank.transfersOutMilli),
    soldMilli: nothing ? null : sumOf(tanks, (tank) => tank.soldMilli),
    closingMilli: sumOrNull(tanks, (tank) => tank.closingMilli),
    varianceMilli: sumOrNull(tanks, (tank) => tank.varianceMilli),
    dips,
  };
}

export interface ProductMonth extends Omit<ProductDay, 'dips'> {
  /** Days on which a tank had no opening or no closing dip. */
  daysWithoutDip: number;
}

/**
 * RPT-10: a product's month: `days` holds its tanks on each day, in order. The opening stock is the first day's and the
 * closing dip the last day's. The variance is the sum of the tank days that have both dips, as the wet-stock report
 * adds them up (RPT-04); null when there is none.
 */
export function productMonth(days: readonly (readonly RecordTankDay[])[]): ProductMonth {
  const each = days.map(productDay);
  const added = (of: (day: ProductDay) => bigint | null) => {
    const recorded = each.flatMap((day) => of(day) ?? []);
    return recorded.length === 0 ? null : sumOf(recorded, (value) => value);
  };
  const counted = days.flat().flatMap(({ varianceMilli }) => varianceMilli ?? []);
  return {
    openingMilli: each[0]?.openingMilli ?? null,
    receivedMilli: added((day) => day.receivedMilli),
    movedMilli: added((day) => day.movedMilli),
    soldMilli: added((day) => day.soldMilli),
    closingMilli: each.at(-1)?.closingMilli ?? null,
    varianceMilli: counted.length === 0 ? null : sumOf(counted, (value) => value),
    daysWithoutDip: each.filter((day, at) => days[at]!.length > 0 && day.varianceMilli === null)
      .length,
  };
}

/** Consecutive days split where a reporting month starts, as [first, last] positions in `days`. */
export function reportingMonths(
  days: readonly string[],
  monthStartDay: number,
): { from: number; to: number }[] {
  const months: { from: number; to: number }[] = [];
  for (const [index, day] of days.entries()) {
    if (index === 0 || Number(day.slice(8)) === monthStartDay)
      months.push({ from: index, to: index });
    else months.at(-1)!.to = index;
  }
  return months;
}

/** A change of what a station charged: the price before, the one after, and the record that brought it. */
export interface ChargedChange<P> {
  at: Date;
  before: P | null;
  after: P | null;
  /** True when a station price ended and the company's applies again. */
  ended: boolean;
}

/**
 * RPT-11: every change of the amount charged for a product at a station from `from` until just before `until`, oldest
 * first. A company price set while the station has its own changes nothing there, and neither does the same amount
 * again. `prices` are those of the product that were not cancelled.
 */
export function chargedChanges<P extends PriceRecord>(
  prices: readonly P[],
  of: { productId: string; unitId: string | null; stationId: string },
  from: Date,
  until: Date,
): ChargedChange<P>[] {
  const mine = prices.filter(
    (price) =>
      price.productId === of.productId &&
      (price.unitId ?? null) === of.unitId &&
      (price.stationId === null || price.stationId === of.stationId),
  );
  const moments = new Set<number>();
  for (const price of mine)
    for (const moment of [price.effectiveAt, price.endsAt])
      if (moment && moment >= from && moment < until) moments.add(moment.getTime());
  return [...moments]
    .sort((a, b) => a - b)
    .flatMap((moment): ChargedChange<P>[] => {
      const inForce = (at: number) =>
        priceInForce(mine, of.productId, of.stationId, new Date(at), of.unitId);
      const before = inForce(moment - 1);
      const after = inForce(moment);
      if (before?.priceKobo === after?.priceKobo) return [];
      return [
        {
          at: new Date(moment),
          before,
          after,
          ended: !!before?.endsAt && before.endsAt.getTime() === moment && after?.stationId == null,
        },
      ];
    });
}
