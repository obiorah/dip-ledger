import { describe, expect, it } from 'vitest';
import {
  dayBefore,
  daysEndingOn,
  dayDips,
  deliveredUnitCostMillikobo,
  deliveryCheck,
  dipThatCounts,
  dipVolume,
  isBelowLowLevel,
  isNegativeStock,
  landedCostKobo,
  lowLevelMilli,
  movementsOf,
  openingDipOf,
  reconcileDay,
  salesByTank,
  soldDuringMilli,
  stockValueKobo,
  toleranceFor,
  ullageMilli,
  type DayMovements,
} from './wet-stock.js';
import { fuelSteps } from './margin.js';

const L = (litres: number) => BigInt(litres) * 1000n;
const naira = (n: number) => BigInt(n) * 100n;

const chart = [
  { dipMm: 0, volumeMilli: 0n },
  { dipMm: 1000, volumeMilli: L(9000) },
  { dipMm: 1100, volumeMilli: L(10000) },
  { dipMm: 1103, volumeMilli: L(10001) },
];

type CostEvent =
  | { kind: 'delivery'; id: string; receivedMilli: bigint; landedKobo: bigint | null }
  | { kind: 'movement'; quantityMilli: bigint };

/** BR-WET-06: the average after each delivery, from fuelSteps (margin.ts), for events in the order they happened. */
const averageCosts = (events: readonly CostEvent[]) =>
  fuelSteps(
    events.map((event, n) =>
      event.kind === 'delivery'
        ? {
            id: event.id,
            type: 'delivery',
            at: new Date(n),
            quantityMilli: event.receivedMilli,
            landedKobo: event.landedKobo,
          }
        : { id: `move ${n}`, type: 'sale', at: new Date(n), quantityMilli: event.quantityMilli },
    ),
  )
    .filter((step) => step.event.type === 'receipt')
    .map((step) => ({
      deliveryId: step.event.id,
      averageMillikobo: step.after.averageMillikobo,
      costMissing: step.unitCostMillikobo === null,
    }));

describe('dips (BR-WET-01)', () => {
  it('BR-WET-01 reads an exact chart row', () => {
    expect(dipVolume(chart, 1000)).toEqual({ ok: true, volumeMilli: L(9000) });
    expect(dipVolume(chart, 1103)).toEqual({ ok: true, volumeMilli: L(10001) });
  });

  it('BR-WET-01 interpolates in a straight line between rows: 1,050 mm is 9,500 L', () => {
    expect(dipVolume(chart, 1050)).toEqual({ ok: true, volumeMilli: L(9500) });
  });

  it('BR-WET-01 rounds an interpolated volume half-up to the thousandth', () => {
    // 1,101 mm: 10,000 L + 1 L × 1/3 = 10,000.333 L
    expect(dipVolume(chart, 1101)).toEqual({ ok: true, volumeMilli: 10_000_333n });
    // 1,102 mm: 10,000 L + 1 L × 2/3 = 10,000.667 L
    expect(dipVolume(chart, 1102)).toEqual({ ok: true, volumeMilli: 10_000_667n });
  });

  it('BR-WET-01 does not care about the order of the chart rows', () => {
    expect(dipVolume([...chart].reverse(), 1050)).toEqual({ ok: true, volumeMilli: L(9500) });
  });

  it('BR-WET-01 rejects a dip outside the chart, never extending it', () => {
    expect(dipVolume(chart, 1104)).toEqual({
      ok: false,
      reason: 'outside_chart',
      minMm: 0,
      maxMm: 1103,
    });
    expect(dipVolume(chart.slice(1), 999)).toMatchObject({ ok: false, reason: 'outside_chart' });
  });

  it('BR-WET-01 needs a chart and a whole millimetre', () => {
    expect(dipVolume([], 10)).toEqual({ ok: false, reason: 'no_chart' });
    expect(dipVolume(chart, 10.5)).toEqual({ ok: false, reason: 'not_a_dip' });
    expect(dipVolume(chart, -1)).toEqual({ ok: false, reason: 'not_a_dip' });
  });
});

describe("the day's dips (WET-02)", () => {
  const dip = (
    id: string,
    tankId: string,
    purpose: string,
    tradingDay: string,
    dippedAt: string,
  ) => ({
    id,
    tankId,
    purpose,
    tradingDay,
    dippedAt,
  });
  const dips = [
    dip('a', 't1', 'opening', '2026-12-27', '2026-12-27T05:10:00Z'),
    dip('b', 't1', 'opening', '2026-12-27', '2026-12-27T05:20:00Z'),
    dip('c', 't1', 'check', '2026-12-27', '2026-12-27T09:00:00Z'),
    dip('d', 't1', 'closing', '2026-12-26', '2026-12-27T04:50:00Z'),
    dip('e', 't2', 'opening', '2026-12-27', '2026-12-27T05:05:00Z'),
  ];

  it('WET-02 a dip taken again counts instead of the earlier one', () => {
    expect(dipThatCounts(dips, 't1', '2026-12-27', 'opening')?.id).toBe('b');
    expect(dipThatCounts([...dips].reverse(), 't1', '2026-12-27', 'opening')?.id).toBe('b');
  });

  it('WET-02 a check dip, or one of another day, is not the opening or closing dip', () => {
    expect(dipThatCounts(dips, 't1', '2026-12-27', 'closing')).toBeNull();
    expect(dipThatCounts(dips, 't1', '2026-12-26', 'closing')?.id).toBe('d');
  });

  it('WET-02 lists every active tank, with null where a dip is missing (never estimated)', () => {
    expect(
      dayDips(['t1', 't2', 't3'], dips, '2026-12-27').map(({ tankId, opening, closing }) => [
        tankId,
        opening?.id ?? null,
        closing?.id ?? null,
      ]),
    ).toEqual([
      ['t1', 'b', null],
      ['t2', 'e', null],
      ['t3', null, null],
    ]);
  });
});

describe('tank limits (WET-05, WET-10)', () => {
  it('WET-10 takes the low level as a quantity, or as a share of capacity', () => {
    const tank = { capacityMilli: L(45000), lowLevelMilli: null, lowLevelPercent: 10 };
    expect(lowLevelMilli(tank)).toBe(L(4500));
    expect(lowLevelMilli({ ...tank, lowLevelMilli: L(3000), lowLevelPercent: null })).toBe(L(3000));
    expect(lowLevelMilli({ ...tank, lowLevelPercent: null })).toBeNull();
  });

  it('WET-10 is below the low level only under it', () => {
    const tank = { capacityMilli: L(45000), lowLevelMilli: L(4500), lowLevelPercent: null };
    expect(isBelowLowLevel(L(4499), tank)).toBe(true);
    expect(isBelowLowLevel(L(4500), tank)).toBe(false);
    expect(isBelowLowLevel(0n, { ...tank, lowLevelMilli: null })).toBe(false);
  });

  it('WET-05 ullage is capacity less stock, never below zero', () => {
    expect(ullageMilli(L(45000), L(10000))).toBe(L(35000));
    expect(ullageMilli(L(45000), L(46000))).toBe(0n);
  });

  it('BR-WET-07 negative book stock is allowed and flagged', () => {
    expect(isNegativeStock(-1n)).toBe(true);
    expect(isNegativeStock(0n)).toBe(false);
  });
});

describe('deliveries (BR-WET-04, WET-03 to WET-05)', () => {
  const tank = { capacityMilli: L(45000), beforeMilli: L(10000), afterMilli: L(42700) };

  it('BR-WET-04 counts the sales during the discharge from the nozzle meters', () => {
    expect(
      soldDuringMilli([
        { before: '1000.00', after: '1150.50' },
        { before: '200', after: '249.5' },
      ]),
    ).toBe(200_000n);
    expect(soldDuringMilli([])).toBe(0n);
    expect(soldDuringMilli([{ before: '10', after: '9' }])).toBeNull();
    expect(soldDuringMilli([{ before: 'x', after: '9' }])).toBeNull();
  });

  it('BR-WET-04 received = after − before + sold during; 100 L short of 33,000 L needs a claim', () => {
    const check = deliveryCheck({
      waybillMilli: L(33000),
      tanks: [{ ...tank, soldDuringMilli: L(200) }],
    });
    expect(check.receivedMilli).toBe(L(32900));
    expect(check.shortMilli).toBe(L(100));
    expect(check.claimNeeded).toBe(true);
    expect(check.overUllage).toBe(false);
  });

  it('WET-04 a short delivery of exactly 0.3% needs no claim', () => {
    const check = deliveryCheck({
      waybillMilli: L(33000),
      tanks: [{ ...tank, soldDuringMilli: L(201) }],
    });
    expect(check.shortMilli).toBe(L(99));
    expect(check.claimNeeded).toBe(false);
  });

  it('WET-04 more than the waybill is a negative short and no claim', () => {
    const check = deliveryCheck({
      waybillMilli: L(32000),
      tanks: [{ ...tank, soldDuringMilli: 0n }],
    });
    expect(check.shortMilli).toBe(L(-700));
    expect(check.claimNeeded).toBe(false);
  });

  it('WET-03 one truck into two tanks adds up both tanks against one waybill', () => {
    const check = deliveryCheck({
      waybillMilli: L(33000),
      tanks: [
        {
          capacityMilli: L(20000),
          beforeMilli: L(5000),
          afterMilli: L(19000),
          soldDuringMilli: 0n,
        },
        {
          capacityMilli: L(30000),
          beforeMilli: L(2000),
          afterMilli: L(21000),
          soldDuringMilli: 0n,
        },
      ],
    });
    expect(check.tanks.map((t) => t.receivedMilli)).toEqual([L(14000), L(19000)]);
    expect(check.receivedMilli).toBe(L(33000));
    expect(check.shortMilli).toBe(0n);
  });

  it('WET-05 fuel sold during the discharge makes room: the CTO’s case is accepted', () => {
    // A 33,000 L tank, 10,000 L before, 32,950 L after, 100 L sold meanwhile: 23,050 L received.
    const check = deliveryCheck({
      waybillMilli: L(23050),
      tanks: [
        {
          capacityMilli: L(33000),
          beforeMilli: L(10000),
          afterMilli: L(32950),
          soldDuringMilli: L(100),
        },
      ],
    });
    expect(check.tanks[0]).toEqual({
      receivedMilli: L(23050),
      ullageMilli: L(23100),
      overUllage: false,
    });
    expect(check.overUllage).toBe(false);
  });

  it('WET-05 refuses a delivery whose dip after is above the capacity', () => {
    const check = deliveryCheck({
      waybillMilli: L(36000),
      tanks: [
        {
          capacityMilli: L(45000),
          beforeMilli: L(10000),
          afterMilli: L(45001),
          soldDuringMilli: L(500),
        },
      ],
    });
    expect(check.tanks[0]).toEqual({
      receivedMilli: L(35501),
      ullageMilli: L(35500),
      overUllage: true,
    });
    expect(check.overUllage).toBe(true);
    // At capacity exactly, it fits.
    const full = deliveryCheck({
      waybillMilli: L(36000),
      tanks: [
        {
          capacityMilli: L(45000),
          beforeMilli: L(10000),
          afterMilli: L(45000),
          soldDuringMilli: L(500),
        },
      ],
    });
    expect(full.overUllage).toBe(false);
  });
});

describe('daily reconciliation (BR-WET-02, BR-WET-03, WET-07 to WET-09)', () => {
  const day: DayMovements = {
    openingMilli: L(20000),
    receivedMilli: L(32900),
    transfersInMilli: 0n,
    meterSalesMilli: L(30000),
    pumpTestsMilli: L(20),
    bulkSalesMilli: 0n,
    transfersOutMilli: 0n,
    closingMilli: L(22800),
    openShifts: 0,
  };

  it('BR-WET-02 BR-WET-03 a 100 L loss on 30,000 L sold is −0.33%, within PMS 0.5%', () => {
    const result = reconcileDay(day, 50);
    expect(result.expectedClosingMilli).toBe(L(22900));
    expect(result.varianceMilli).toBe(L(-100));
    expect(result.varianceBp).toBe(-33n);
    expect(result.status).toBe('within');
    expect(result.final).toBe(true);
    expect(result.missing).toEqual([]);
  });

  it('BR-WET-03 the same loss on AGO at 0.3% is a loss', () => {
    expect(reconcileDay(day, 30).status).toBe('loss');
  });

  it('BR-WET-02 transfers in and out move the expected closing; pump tests are not taken off twice', () => {
    const result = reconcileDay(
      { ...day, transfersInMilli: L(1000), transfersOutMilli: L(400), closingMilli: L(23600) },
      50,
    );
    expect(result.expectedClosingMilli).toBe(L(23500));
    expect(result.varianceMilli).toBe(L(100));
    expect(result.status).toBe('within');
  });

  it('BR-WET-03 a gain above tolerance is a gain', () => {
    expect(reconcileDay({ ...day, closingMilli: L(23100) }, 50).status).toBe('gain');
  });

  it('BR-WET-03 exactly at the tolerance is within', () => {
    // 150 L of 30,000 L is 0.5%
    expect(reconcileDay({ ...day, closingMilli: L(22750) }, 50).status).toBe('within');
    expect(reconcileDay({ ...day, closingMilli: 22_749_999n }, 50).status).toBe('loss');
  });

  it('WET-07 a missing closing dip is "Dip missing", never estimated', () => {
    const result = reconcileDay({ ...day, closingMilli: null }, 50);
    expect(result.missing).toEqual(['closing_dip']);
    expect(result.expectedClosingMilli).toBe(L(22900));
    expect(result.varianceMilli).toBeNull();
    expect(result.status).toBeNull();
    expect(result.final).toBe(false);
  });

  it('WET-07 without an opening dip there is no expected closing', () => {
    const result = reconcileDay({ ...day, openingMilli: null }, 50);
    expect(result.missing).toEqual(['opening_dip']);
    expect(result.expectedClosingMilli).toBeNull();
    expect(result.final).toBe(false);
  });

  it('WET-07 a shift still open holds the day, with the figures so far', () => {
    const result = reconcileDay({ ...day, openShifts: 1 }, 50);
    expect(result.final).toBe(false);
    expect(result.varianceMilli).toBe(L(-100));
  });

  it('BR-WET-03 a day with no sales has no percentage, and any variance shows', () => {
    const quiet = { ...day, receivedMilli: 0n, meterSalesMilli: 0n, closingMilli: L(20000) };
    expect(reconcileDay(quiet, 50)).toMatchObject({ varianceBp: null, status: 'within' });
    expect(reconcileDay({ ...quiet, closingMilli: L(19990) }, 50).status).toBe('loss');
  });

  it('BR-WET-03 the default tolerance of DPK is 0.3%', () => {
    expect(toleranceFor({ id: 't1', productId: 'dpk', presetKey: 'DPK' }, [])).toBe(30);
  });

  it('WET-09 a tank tolerance wins over the product one, which wins over the preset', () => {
    const tank = { id: 't1', productId: 'pms', presetKey: 'PMS' };
    expect(toleranceFor(tank, [])).toBe(50);
    expect(toleranceFor({ ...tank, presetKey: 'AGO' }, [])).toBe(30);
    expect(toleranceFor({ ...tank, presetKey: 'LPG' }, [])).toBe(100);
    expect(toleranceFor({ ...tank, presetKey: null }, [])).toBe(50);
    const settings = [
      { productId: 'pms', tankId: null, toleranceBp: 40, setAt: '2026-12-01T00:00:00Z' },
      { productId: 'pms', tankId: null, toleranceBp: 45, setAt: '2026-12-02T00:00:00Z' },
      { productId: 'ago', tankId: null, toleranceBp: 10, setAt: '2026-12-03T00:00:00Z' },
    ];
    expect(toleranceFor(tank, settings)).toBe(45);
    expect(
      toleranceFor(tank, [
        ...settings,
        { productId: 'pms', tankId: 't1', toleranceBp: 70, setAt: '2026-11-01T00:00:00Z' },
      ]),
    ).toBe(70);
  });
});

describe('tank ledger (BR-WET-02)', () => {
  it('BR-WET-02 a closing posts its net sold litres per tank, from each nozzle’s tank', () => {
    const byTank = salesByTank([
      { tankId: 'a', soldMilli: L(100) },
      { tankId: 'b', soldMilli: L(40) },
      { tankId: 'a', soldMilli: L(60) },
    ]);
    expect([...byTank]).toEqual([
      ['a', L(160)],
      ['b', L(40)],
    ]);
  });
});

describe('fuel cost (BR-WET-06, WET-11)', () => {
  it('BR-WET-06 landed cost is product cost on the waybill litres plus freight and other costs', () => {
    const cost = {
      productCostPerUnitKobo: naira(800),
      freightKobo: naira(150_000),
      otherCostsKobo: naira(50_000),
    };
    expect(landedCostKobo(cost, L(33000))).toBe(naira(26_600_000));
  });

  it('BR-WET-06 delivered unit cost = landed ÷ received, in millikobo per litre', () => {
    // ₦26,600,000 ÷ 32,900 L = ₦808.51063… per litre
    expect(deliveredUnitCostMillikobo(naira(26_600_000), L(32900))).toBe(80_851_064n);
    expect(() => deliveredUnitCostMillikobo(1n, 0n)).toThrow(RangeError);
  });

  it('BR-WET-06 10,000 L at ₦800 and 30,000 L at ₦830 average ₦822.50', () => {
    const result = averageCosts([
      { kind: 'delivery', id: 'd1', receivedMilli: L(10000), landedKobo: naira(8_000_000) },
      { kind: 'delivery', id: 'd2', receivedMilli: L(30000), landedKobo: naira(24_900_000) },
    ]);
    expect(result).toEqual([
      { deliveryId: 'd1', averageMillikobo: 80_000_000n, costMissing: false },
      { deliveryId: 'd2', averageMillikobo: 82_250_000n, costMissing: false },
    ]);
    expect(stockValueKobo(L(40000), 82_250_000n)).toBe(naira(32_900_000));
  });

  it('BR-WET-06 sales between deliveries change the weights', () => {
    const result = averageCosts([
      { kind: 'delivery', id: 'd1', receivedMilli: L(10000), landedKobo: naira(8_000_000) },
      { kind: 'movement', quantityMilli: L(-5000) },
      { kind: 'delivery', id: 'd2', receivedMilli: L(5000), landedKobo: naira(4_500_000) },
    ]);
    // (5,000 × 800 + 5,000 × 900) ÷ 10,000 = ₦850
    expect(result[1]!.averageMillikobo).toBe(85_000_000n);
  });

  it('BR-WET-06 at zero or negative stock the average is the delivered unit cost', () => {
    const result = averageCosts([
      { kind: 'delivery', id: 'd1', receivedMilli: L(10000), landedKobo: naira(8_000_000) },
      { kind: 'movement', quantityMilli: L(-10500) },
      { kind: 'delivery', id: 'd2', receivedMilli: L(5000), landedKobo: naira(4_500_000) },
    ]);
    expect(result[1]!.averageMillikobo).toBe(90_000_000n);
  });

  it('WET-11 a delivery without a cost keeps the last average and is flagged', () => {
    const events = [
      {
        kind: 'delivery' as const,
        id: 'd1',
        receivedMilli: L(10000),
        landedKobo: naira(8_000_000),
      },
      { kind: 'delivery' as const, id: 'd2', receivedMilli: L(10000), landedKobo: null },
      {
        kind: 'delivery' as const,
        id: 'd3',
        receivedMilli: L(20000),
        landedKobo: naira(18_000_000),
      },
    ];
    const before = averageCosts(events);
    expect(before[1]).toEqual({
      deliveryId: 'd2',
      averageMillikobo: 80_000_000n,
      costMissing: true,
    });
    // d2's litres still count as stock: (20,000 × 800 + 20,000 × 900) ÷ 40,000 = ₦850
    expect(before[2]!.averageMillikobo).toBe(85_000_000n);

    // WET-11: the cost entered later recalculates every later average; the litres never change.
    const after = averageCosts(
      events.map((e) => (e.id === 'd2' ? { ...e, landedKobo: naira(9_000_000) } : e)),
    );
    // (10,000 × 800 + 10,000 × 900) ÷ 20,000 = ₦850
    expect(after[1]).toEqual({
      deliveryId: 'd2',
      averageMillikobo: 85_000_000n,
      costMissing: false,
    });
    // (20,000 × 850 + 20,000 × 900) ÷ 40,000 = ₦875
    expect(after[2]!.averageMillikobo).toBe(87_500_000n);
  });

  it('WET-11 with no cost yet there is no average', () => {
    expect(
      averageCosts([{ kind: 'delivery', id: 'd1', receivedMilli: L(1000), landedKobo: null }]),
    ).toEqual([{ deliveryId: 'd1', averageMillikobo: null, costMissing: true }]);
  });
});

describe('the day of a tank from its ledger (WET-07)', () => {
  it("WET-07 SHF-17 a reopened shift's earlier sales leave the day and its corrected ones count", () => {
    const day = movementsOf([
      { entryType: 'delivery', reversesType: null, quantityMilli: L(9900) },
      { entryType: 'transfer_in', reversesType: null, quantityMilli: L(500) },
      { entryType: 'transfer_out', reversesType: null, quantityMilli: -L(1000) },
      // Version 1 said 100 L; the owner reopened it and the meters said 90 L.
      { entryType: 'sale', reversesType: null, quantityMilli: -L(100) },
      { entryType: 'reversal', reversesType: 'sale', quantityMilli: L(100) },
      { entryType: 'sale', reversesType: null, quantityMilli: -L(90) },
      { entryType: 'sale', reversesType: null, quantityMilli: -L(2000) },
    ]);
    expect(day).toEqual({
      receivedMilli: L(9900),
      transfersInMilli: L(500),
      meterSalesMilli: L(2090),
      transfersOutMilli: L(1000),
    });
    // 20,000 + 9,900 + 500 − 2,090 − 1,000 = 27,310 L expected; the dip says 27,300 L.
    const result = reconcileDay(
      {
        openingMilli: L(20000),
        ...day,
        pumpTestsMilli: L(5),
        bulkSalesMilli: 0n,
        closingMilli: L(27300),
        openShifts: 0,
      },
      50,
    );
    expect(result).toMatchObject({
      expectedClosingMilli: L(27310),
      varianceMilli: -L(10),
      // −10 ÷ 2,090 = −0.48%, within PMS's 0.5%.
      varianceBp: -48n,
      status: 'within',
      final: true,
    });
  });

  it('WET-07 refuses a ledger entry it does not know', () => {
    expect(() =>
      movementsOf([{ entryType: 'reversal', reversesType: null, quantityMilli: 1n }]),
    ).toThrow(RangeError);
  });

  it("BR-WET-02 the opening is the previous day's closing dip, else the day's opening dip", () => {
    const dip = (purpose: string, tradingDay: string, dippedAt: string) => ({
      tankId: 't1',
      purpose,
      tradingDay,
      dippedAt,
    });
    const closing = dip('closing', '2026-12-31', '2026-12-31T21:00:00Z');
    const opening = dip('opening', '2027-01-01', '2027-01-01T06:10:00Z');
    expect(dayBefore('2027-01-01')).toBe('2026-12-31');
    expect(dayBefore('2028-03-01')).toBe('2028-02-29');
    expect(openingDipOf([closing, opening], 't1', '2027-01-01')).toBe(closing);
    expect(openingDipOf([opening], 't1', '2027-01-01')).toBe(opening);
    // An older closing dip is not carried forward over a missed day.
    expect(openingDipOf([closing], 't1', '2027-01-02')).toBeNull();
  });
});

describe('the days of a trend (WET-12)', () => {
  it('WET-12 counts 30 trading days back across a month and a leap day', () => {
    const days = daysEndingOn('2028-03-10', 30);
    expect(days).toHaveLength(30);
    expect(days[0]).toBe('2028-02-10');
    expect(days).toContain('2028-02-29');
    expect(days.at(-1)).toBe('2028-03-10');
    expect(daysEndingOn('2027-01-01', 2)).toEqual(['2026-12-31', '2027-01-01']);
    expect(() => daysEndingOn('2027-01-01', 0)).toThrow(RangeError);
  });
});
