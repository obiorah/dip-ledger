import { describe, expect, it } from 'vitest';
import { noExpenses, stationDayFigures, type DayShift, type DayTill } from './daily-figures.js';
import {
  addAlerts,
  changeInTenths,
  dayCashDifference,
  fuelParts,
  isDayIncomplete,
  openAlerts,
  shortThisWeek,
  weekBefore,
} from './dashboard.js';

const shift = (varianceKobo: bigint, status: DayShift['status'] = 'closed'): DayShift => ({
  status,
  mode: 'totals',
  nozzles: [],
  count: { declaredCashKobo: 0n, varianceKobo, cardKobo: 0n, transferKobo: 0n },
  shopCardKobo: 0n,
  terminals: [],
  cashExpensesKobo: 0n,
});
const till = (varianceKobo: bigint): DayTill => ({
  status: 'closed',
  terminals: [],
  insideShift: false,
  paid: { cash: 0n, card: 0n, transfer: 0n },
  refunded: { cash: 0n, card: 0n, transfer: 0n },
  categories: [],
  count: { declaredCashKobo: 0n, openingFloatKobo: 0n, varianceKobo },
  cashExpensesKobo: 0n,
});
const day = (shifts: DayShift[], tills: DayTill[] = []) =>
  stationDayFigures({ shifts, tills, dayTerminals: [], expenses: noExpenses() });

describe('RPT-01 the dashboard', () => {
  it('RPT-01 the cash difference takes shifts and mart tills; null while nothing is counted', () => {
    expect(dayCashDifference(day([shift(-500n)], [till(200n)]))).toBe(-300n);
    expect(dayCashDifference(day([], [till(0n)]))).toBe(0n);
    expect(dayCashDifference(day([]))).toBeNull();
  });

  it('RPT-01 NOT-04 open alerts are what waits or is beyond a limit, and add up over stations', () => {
    const figures = day([shift(-1n, 'pending_approval'), shift(0n)]);
    figures.expenses.pending.count = 2;
    const one = openAlerts({ figures, cardAlerts: 0, tanksBeyondLimit: 1, lateSync: true });
    expect(one).toEqual([
      { kind: 'waiting', count: 1 },
      { kind: 'tank', count: 1 },
      { kind: 'expense', count: 2 },
      { kind: 'sync', count: 1 },
    ]);
    expect(addAlerts([one, one, []])).toContainEqual({ kind: 'expense', count: 4 });
    expect(
      openAlerts({ figures: day([]), cardAlerts: 0, tanksBeyondLimit: 0, lateSync: false }),
    ).toEqual([]);
  });

  it('RPT-01 a day is incomplete after six hours without a sync, up to now or to the day’s end', () => {
    const end = new Date('2027-01-05T05:00:00Z');
    const later = new Date('2027-01-09T12:00:00Z');
    const synced = (at: string) => new Date(at);
    expect(isDayIncomplete(synced('2027-01-04T22:00:00Z'), end, later)).toBe(true);
    expect(isDayIncomplete(synced('2027-01-05T00:00:00Z'), end, later)).toBe(false);
    // The day still runs: up to now.
    const now = new Date('2027-01-04T12:00:00Z');
    expect(isDayIncomplete(synced('2027-01-04T07:00:00Z'), end, now)).toBe(false);
    expect(isDayIncomplete(synced('2027-01-04T05:59:00Z'), end, now)).toBe(true);
    expect(isDayIncomplete(null, end, now)).toBe(false);
  });

  it('RPT-01 PMS, AGO and every other fuel; LPG is in the value and never in the litres', () => {
    const fuel = (presetKey: string | null, unit: string, sold: bigint) => ({
      presetKey,
      unit,
      soldMilli: sold,
      valueKobo: sold * 2n,
    });
    expect(
      fuelParts([
        fuel('PMS', 'litre', 10n),
        fuel('AGO', 'litre', 5n),
        fuel('DPK', 'litre', 3n),
        fuel('LPG', 'kg', 2n),
      ]),
    ).toEqual({
      pms: { litresMilli: 10n, valueKobo: 20n },
      ago: { litresMilli: 5n, valueKobo: 10n },
      other: { litresMilli: 3n, valueKobo: 10n },
      total: { litresMilli: 18n, valueKobo: 40n },
    });
  });

  it('RPT-01 the same weekday last week, and the change to a tenth of a per cent', () => {
    expect(weekBefore('2027-01-03')).toBe('2026-12-27');
    expect(changeInTenths(780n, 1000n)).toBe(-220n);
    expect(changeInTenths(10_005n, 10_000n)).toBe(1n);
    expect(changeInTenths(5n, 0n)).toBeNull();
    expect(changeInTenths(0n, 5n)).toBeNull();
  });

  it('RPT-01 which station is short this week: largest shortage first, nothing counted last', () => {
    expect(
      shortThisWeek([
        { stationId: 'over', days: [day([shift(5n)])] },
        { stationId: 'none', days: [day([])] },
        { stationId: 'short', days: [day([shift(-5n)]), day([shift(-4n)], [till(1n)])] },
      ]),
    ).toEqual([
      { stationId: 'short', differenceKobo: -8n },
      { stationId: 'over', differenceKobo: 5n },
      { stationId: 'none', differenceKobo: null },
    ]);
  });
});
