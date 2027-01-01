// RPT-01, NOT-04 (P1.7, web redesign part B): what the owner's dashboard and the daily summary work out from the
// daily figures (RPT-13). Nothing here reads or adds up sales a second way.
import { addDayFigures, type DayFigures } from './daily-figures.js';
import { divideHalfUp } from './money.js';
import { LATE_SYNC_MS } from './overview.js';

/**
 * RPT-01 "cash variance": the counted shifts' and mart tills' differences together, short netted against over as the
 * reports do. Null while nothing is counted: not recorded, never ₦0.00.
 */
export function dayCashDifference({ fuel, shop }: DayFigures): bigint | null {
  return fuel.countedShifts + shop.countedTills === 0
    ? null
    : fuel.cashDifferenceKobo + shop.cashDifferenceKobo;
}

export const ALERT_KINDS = ['waiting', 'card', 'tank', 'expense', 'sync'] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];
export interface OpenAlert {
  kind: AlertKind;
  count: number;
}

/**
 * RPT-01, NOT-04 "open alerts" of a station and day.
 *
 * TODO(PRD-GAP): the PRD does not say what an open alert is. Meanwhile: counts waiting for a decision, card terminals more
 * than ₦500 off (BR-SHF-09), tanks beyond their limit (WET-08), expenses waiting for a decision, and a late sync.
 */
export function openAlerts(of: {
  figures: DayFigures;
  cardAlerts: number;
  tanksBeyondLimit: number;
  lateSync: boolean;
}): OpenAlert[] {
  const { fuel, shop, expenses } = of.figures;
  const count: Record<AlertKind, number> = {
    waiting: fuel.waitingShifts + shop.waitingTills,
    card: of.cardAlerts,
    tank: of.tanksBeyondLimit,
    expense: expenses.pending.count,
    sync: of.lateSync ? 1 : 0,
  };
  return ALERT_KINDS.filter((kind) => count[kind] > 0).map((kind) => ({
    kind,
    count: count[kind],
  }));
}

const ALERT_WORDS: Record<AlertKind, [one: string, many: string]> = {
  waiting: ['count to decide', 'counts to decide'],
  card: ['card difference', 'card differences'],
  tank: ['tank beyond its limit', 'tanks beyond their limits'],
  expense: ['expense to decide', 'expenses to decide'],
  sync: ['late sync', 'late syncs'],
};

/** RPT-01, NOT-04: the open alerts in words, "2 counts to decide, 1 late sync", or "None". */
export function alertsText(alerts: readonly OpenAlert[]): string {
  if (alerts.length === 0) return 'None';
  return alerts
    .map(({ kind, count }) => `${count} ${ALERT_WORDS[kind][count === 1 ? 0 : 1]}`)
    .join(', ');
}

/** The alerts of several stations together. */
export function addAlerts(each: readonly (readonly OpenAlert[])[]): OpenAlert[] {
  return ALERT_KINDS.map((kind) => ({
    kind,
    count: each.flat().reduce((sum, alert) => sum + (alert.kind === kind ? alert.count : 0), 0),
  })).filter(({ count }) => count > 0);
}

/**
 * RPT-01: whether a day's figures may miss records of a station, because nothing synced for six hours up to now, or up to
 * the day's end for a day that is over. Example: the day ended at 06:00 on the 5th and the phone last synced at 23:00 on the
 * 4th: seven hours, so the 4th is incomplete until it syncs again. A station that never synced is not marked (see isLateSync).
 */
export function isDayIncomplete(lastSyncedAt: Date | null, dayEnd: Date, now: Date): boolean {
  const until = Math.min(now.getTime(), dayEnd.getTime());
  return lastSyncedAt !== null && until - lastSyncedAt.getTime() > LATE_SYNC_MS;
}

export interface FuelAmount {
  /** Litres only: 0 for what is sold in another unit, such as LPG by the kilogram. */
  litresMilli: bigint;
  valueKobo: bigint;
}

/** README section 7, Sales by day: PMS in ink, AGO in amber, every other fuel in slate (CTO, 1 Jan 2027). */
export interface FuelParts {
  pms: FuelAmount;
  ago: FuelAmount;
  other: FuelAmount;
  total: FuelAmount;
}

export function fuelParts(
  fuels: readonly {
    presetKey: string | null;
    unit: string;
    soldMilli: bigint;
    valueKobo: bigint;
  }[],
): FuelParts {
  const none = (): FuelAmount => ({ litresMilli: 0n, valueKobo: 0n });
  const parts: FuelParts = { pms: none(), ago: none(), other: none(), total: none() };
  for (const fuel of fuels) {
    const own =
      fuel.presetKey === 'PMS' ? parts.pms : fuel.presetKey === 'AGO' ? parts.ago : parts.other;
    for (const part of [own, parts.total]) {
      part.valueKobo += fuel.valueKobo;
      if (fuel.unit === 'litre') part.litresMilli += fuel.soldMilli;
    }
  }
  return parts;
}

/** The same weekday a week before. */
export function weekBefore(tradingDay: string): string {
  return new Date(Date.parse(`${tradingDay}T00:00:00Z`) - 7 * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/**
 * README section 7: how much more or less than the same weekday last week, in tenths of a per cent, a half rounded up. Null
 * when either has no sale. Example: ₦780 against ₦1,000 is −220 (−22.0%).
 */
export function changeInTenths(now: bigint, before: bigint): bigint | null {
  return now <= 0n || before <= 0n ? null : divideHalfUp((now - before) * 1000n, before);
}

/** Which station is short this week: each station's days together, largest shortage first, one with no count last. */
export function shortThisWeek(
  stations: readonly { stationId: string; days: readonly DayFigures[] }[],
): { stationId: string; differenceKobo: bigint | null }[] {
  return stations
    .map(({ stationId, days }) => ({
      stationId,
      differenceKobo: dayCashDifference(addDayFigures(days)),
    }))
    .sort((a, b) => {
      if (a.differenceKobo === b.differenceKobo) return 0;
      if (a.differenceKobo === null) return 1;
      if (b.differenceKobo === null) return -1;
      return a.differenceKobo < b.differenceKobo ? -1 : 1;
    });
}
