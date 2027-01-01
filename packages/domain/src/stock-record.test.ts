import { describe, expect, it } from 'vitest';
import type { PriceRecord } from './prices.js';
import {
  chargedChanges,
  productDay,
  productMonth,
  reportingMonths,
  shownColumns,
  STOCK_RECORD_COLUMNS,
  stockRecordLayout,
  tankCounts,
  type RecordTankDay,
} from './stock-record.js';

const tank = (tankName: string, more: Partial<RecordTankDay> = {}): RecordTankDay => ({
  tankName,
  openingMilli: 10_000_000n,
  receivedMilli: 5_000_000n,
  transfersInMilli: 0n,
  transfersOutMilli: 1_000_000n,
  soldMilli: 3_000_000n,
  closingMilli: 10_950_000n,
  varianceMilli: -50_000n,
  ...more,
});

describe('RPT-10 a product’s day over its tanks', () => {
  it('RPT-10 adds the tanks up, and the figures explain each other', () => {
    const day = productDay([
      tank('Tank 1'),
      tank('Tank 2', { transfersInMilli: 200_000n, varianceMilli: -250_000n }),
    ]);
    expect(day).toEqual({
      openingMilli: 20_000_000n,
      receivedMilli: 10_000_000n,
      movedMilli: -1_800_000n,
      soldMilli: 6_000_000n,
      closingMilli: 21_900_000n,
      varianceMilli: -300_000n,
      dips: 'Complete',
    });
    expect(
      day.closingMilli! -
        (day.openingMilli! + day.receivedMilli! + day.movedMilli! - day.soldMilli!),
    ).toBe(day.varianceMilli);
  });

  it('RPT-10 says which dip is missing and shows no part of the stock as the stock', () => {
    const missing = { closingMilli: null, varianceMilli: null };
    expect(productDay([tank('Tank 1'), tank('Tank 2', missing)])).toMatchObject({
      openingMilli: 20_000_000n,
      closingMilli: null,
      varianceMilli: null,
      dips: 'No closing dip (Tank 2)',
    });
    expect(productDay([tank('Tank 1', missing)]).dips).toBe('No closing dip');
    expect(productDay([tank('Tank 1', { ...missing, openingMilli: null })]).dips).toBe('No dip');
  });

  it('RPT-10 a day on which nothing was recorded has no figure, and adds none to its month', () => {
    const nothing = {
      openingMilli: null,
      closingMilli: null,
      varianceMilli: null,
      receivedMilli: 0n,
      transfersInMilli: 0n,
      transfersOutMilli: 0n,
      soldMilli: 0n,
    };
    const idle = [tank('Tank 1', nothing)];
    expect(productDay(idle)).toMatchObject({
      receivedMilli: null,
      movedMilli: null,
      soldMilli: null,
    });
    expect(productMonth([idle, idle])).toMatchObject({ receivedMilli: null, soldMilli: null });
    // A dip alone is a record: nothing came in or was sold that day.
    expect(productDay([tank('Tank 1', { ...nothing, openingMilli: 5n })]).soldMilli).toBe(0n);
    expect(productMonth([idle, [tank('Tank 1')]]).soldMilli).toBe(tank('Tank 1').soldMilli);
  });

  it('RPT-10 a month opens with its first day, closes with its last, and counts the days without a dip', () => {
    const gone = { closingMilli: null, varianceMilli: null };
    expect(
      productMonth([[tank('1')], [tank('1', gone)], [tank('1', { closingMilli: 7n })]]),
    ).toEqual({
      openingMilli: 10_000_000n,
      receivedMilli: 15_000_000n,
      movedMilli: -3_000_000n,
      soldMilli: 9_000_000n,
      closingMilli: 7n,
      varianceMilli: -100_000n,
      daysWithoutDip: 1,
    });
    expect(productMonth([[tank('1', gone)]]).varianceMilli).toBeNull();
  });

  it('RPT-10 SET-14 an archived tank is no missing dip after the day it was archived', () => {
    const quiet = {
      openingMilli: null,
      receivedMilli: 0n,
      transfersOutMilli: 0n,
      soldMilli: 0n,
      closingMilli: null,
      varianceMilli: null,
    };
    const day = '2026-12-10';
    expect(tankCounts(tank('1', quiet), '2026-12-09', day)).toBe(true);
    expect(tankCounts(tank('1', quiet), day, null)).toBe(true);
    expect(tankCounts(tank('1', { ...quiet, openingMilli: 1n }), day, day)).toBe(true);
    expect(tankCounts(tank('1', { ...quiet, openingMilli: 1n }), '2026-12-11', day)).toBe(false);
    expect(tankCounts(tank('1', quiet), day, day)).toBe(false);
    expect(tankCounts(tank('1', { ...quiet, soldMilli: 1n }), '2026-12-11', day)).toBe(true);
    expect(productDay([])).toMatchObject({ openingMilli: null, closingMilli: null });
    expect(productMonth([[tank('1')], []]).daysWithoutDip).toBe(0);
  });

  it('RPT-10 splits the days where the business’s month starts', () => {
    const days = ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'];
    expect(reportingMonths(days, 1)).toEqual([
      { from: 0, to: 1 },
      { from: 2, to: 3 },
    ]);
    expect(reportingMonths(days, 26)).toEqual([{ from: 0, to: 3 }]);
  });
});

describe('RPT-10 the business’s own columns', () => {
  it('RPT-10 shows, hides, renames and orders them, and takes in a column added since', () => {
    const keys = STOCK_RECORD_COLUMNS.daily.map(({ key }) => key);
    expect(shownColumns('daily', stockRecordLayout(null)).map(({ key }) => key)).toEqual(keys);
    const layout = stockRecordLayout({
      daily: [
        { key: 'product', label: 'PRODUCT TYPE', shown: true },
        { key: 'day', label: 'Date', shown: true },
        { key: 'unit', label: 'Unit', shown: false },
        { key: 'removed', label: 'Gone', shown: true },
      ],
    });
    const shown = shownColumns('daily', layout);
    expect(shown.slice(0, 3)).toEqual([
      { key: 'product', label: 'PRODUCT TYPE', type: 'text' },
      { key: 'day', label: 'Date', type: 'day' },
      { key: 'opening', label: 'Opening stock', type: 'quantity' },
    ]);
    expect(shown.map(({ key }) => key)).not.toContain('unit');
    expect(layout.daily).toHaveLength(keys.length);
  });
});

describe('RPT-11 what a station charged', () => {
  const at = (day: number) => new Date(Date.UTC(2027, 0, day));
  const price = (kobo: bigint, day: number, stationId: string | null, endsAt: Date | null = null) =>
    ({
      productId: 'pms',
      unitId: null,
      stationId,
      priceKobo: kobo,
      effectiveAt: at(day),
      endsAt,
    }) satisfies PriceRecord;
  const prices = [
    price(900n, 1, null),
    price(950n, 3, null),
    price(940n, 5, 'ikeja', at(9)),
    price(960n, 7, null),
    price(960n, 11, null),
    price(990n, 12, 'lekki'),
  ];
  const changes = (from: number, until: number, stationId = 'ikeja') =>
    chargedChanges(prices, { productId: 'pms', unitId: null, stationId }, at(from), at(until)).map(
      (change) => [
        change.at.getUTCDate(),
        change.before?.priceKobo ?? null,
        change.after?.priceKobo ?? null,
        change.ended,
      ],
    );

  it('RPT-11 lists each change with the price before, and a station price that ended', () => {
    expect(changes(1, 31)).toEqual([
      [1, null, 900n, false],
      [3, 900n, 950n, false],
      [5, 950n, 940n, false],
      // The company price of the 7th changed nothing here until the station's own ended.
      [9, 940n, 960n, true],
    ]);
    expect(changes(1, 31, 'lekki').map(([day]) => day)).toEqual([1, 3, 7, 12]);
  });

  it('RPT-11 keeps to the period and still knows the price before it', () => {
    expect(changes(3, 9)).toEqual([
      [3, 900n, 950n, false],
      [5, 950n, 940n, false],
    ]);
  });
});
