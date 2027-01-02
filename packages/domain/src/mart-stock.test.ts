import { describe, expect, it } from 'vitest';
import {
  addDays,
  onTheWayFrom,
  arrivalNeedsAsking,
  ageingBucket,
  daysOverdue,
  invoiceDueOn,
  receiptValueKobo,
  supplierAgeing,
  supplierInvoiceKobo,
  isLitreUnit,
  openedLitresMilli,
  orderLineTotalKobo,
  orderStatusAfterReceipts,
  receiptLineTotalKobo,
  orderTotalKobo,
  purchaseOrderNumber,
  adjustmentValue,
  countDifferenceMilli,
  countersDisagree,
  countNeedsApproval,
  withinApprovalLimit,
  countItemOutcome,
  DEFAULT_ADJUSTMENT_LIMIT_KOBO,
  inStockOrder,
  isLowStock,
  lateCountCorrection,
  nearExpiry,
  packUnitCostMillikobo,
  positionAt,
  positionValueKobo,
  receiptCheck,
  reorderPacks,
  dueStockDigests,
  isMonday,
  nextStockDigest,
  stockDigestAt,
  replayBatches,
  replayStock,
  stockAt,
  stockMovements,
  stockSteps,
  stockValuation,
  transferArrivalStatus,
  transferDifferences,
  isSlowMover,
  writeOffNeedsApproval,
  type BatchEvent,
  type CountEntry,
  type SentGoods,
  type StockEvent,
} from './mart-stock.js';

const units = (n: number) => BigInt(n) * 1000n;
const naira = (n: number) => BigInt(n) * 100n;
/** Cost of one base unit in millikobo from naira. */
const perUnit = (n: number) => BigInt(Math.round(n * 100)) * 1000n;
const at = (hhmm: string, day = '2026-12-29') => new Date(`${day}T${hhmm}:00Z`);
const IKEJA = 'ikeja';
const LEKKI = 'lekki';

let seq = 0;
function entry(e: Omit<StockEvent, 'id' | 'stationId'> & { id?: string; stationId?: string }) {
  seq += 1;
  return { id: e.id ?? `e${String(seq).padStart(3, '0')}`, stationId: IKEJA, ...e } as StockEvent;
}

/** What the API reads from the running position (ADR 0023), taken here from a replay. */
const onHandIn = (events: readonly StockEvent[]) => (moment: Date) =>
  stockAt(events, IKEJA, moment);
const positionsIn = (items: ReadonlyMap<string, readonly StockEvent[]>, until?: Date) =>
  new Map([...items].map(([id, events]) => [id, positionAt(events, IKEJA, until)]));
const sentFrom = (
  items: ReadonlyMap<string, readonly StockEvent[]>,
  stationId: string,
  arrivals: ReadonlyMap<string, Date>,
): SentGoods[] =>
  [...items].flatMap(([productId, events]) =>
    events
      .filter((event) => event.type === 'transfer_out' && event.stationId === stationId)
      .map((event) => ({
        productId,
        sentAt: event.at,
        quantityMilli: -event.quantityMilli,
        costMillikobo: replayStock(events).transferCosts.get(event.transferId!) ?? null,
        endedAt:
          arrivals.get(event.transferId!) ??
          events.find((one) => one.type === 'transfer_back' && one.transferId === event.transferId)
            ?.at ??
          null,
      })),
  );

describe('BR-MRT-05 counts by when each line was counted', () => {
  it('BR-MRT-05 INV-01 a sale that arrives after the count was posted, made before its line was counted, is not taken off twice', () => {
    // 50 received at 08:00; 3 sold at 09:00 (here before posting); 46 counted at 10:00.
    const ledger: StockEvent[] = [
      entry({
        id: 'r1',
        type: 'receipt',
        at: at('08:00'),
        quantityMilli: units(50),
        costMillikobo: perUnit(100),
      }),
      entry({ id: 's1', type: 'sale', at: at('09:00'), quantityMilli: -units(3) }),
    ];
    const countedAt = at('10:00');
    const difference = countDifferenceMilli(units(46), onHandIn(ledger), countedAt);
    expect(difference).toBe(-units(1));
    ledger.push(entry({ id: 'c1', type: 'count', at: countedAt, quantityMilli: difference }));
    expect(stockAt(ledger, IKEJA, countedAt)).toBe(units(46));

    // A phone that was offline uploads a sale of 2 made at 09:30, before the line was counted.
    const late = entry({ id: 's2', type: 'sale', at: at('09:30'), quantityMilli: -units(2) });
    const correction = lateCountCorrection([{ id: 'line1', stationId: IKEJA, countedAt }], late);
    expect(correction).toEqual({ countLineId: 'line1', at: countedAt, quantityMilli: units(2) });
    ledger.push(late);
    ledger.push(
      entry({
        id: 'cc1',
        type: 'count_correction',
        at: correction!.at,
        quantityMilli: correction!.quantityMilli,
      }),
    );
    // Stock at the count is again what was counted, and on hand is 46.
    expect(stockAt(ledger, IKEJA, countedAt)).toBe(units(46));
    expect(positionAt(ledger, IKEJA).onHandMilli).toBe(units(46));
    // The sale is still in the ledger: just before the count, stock was 45.
    expect(stockAt(ledger, IKEJA, at('09:59'))).toBe(units(45));
  });

  it('BR-MRT-05 a sale made after the line was counted needs no correction', () => {
    const late = { stationId: IKEJA, at: at('10:05'), quantityMilli: -units(2) };
    expect(
      lateCountCorrection([{ id: 'line1', stationId: IKEJA, countedAt: at('10:00') }], late),
    ).toBeNull();
  });

  it('BR-MRT-05 only the earliest counted line after the entry is corrected; from there on the counts hold', () => {
    const lines = [
      { id: 'b', stationId: IKEJA, countedAt: at('12:00') },
      { id: 'a', stationId: IKEJA, countedAt: at('10:00') },
      { id: 'other-station', stationId: LEKKI, countedAt: at('09:45') },
    ];
    const late = { stationId: IKEJA, at: at('09:30'), quantityMilli: -units(2) };
    expect(lateCountCorrection(lines, late)?.countLineId).toBe('a');
    // A sale exactly at the moment a line was counted had already happened.
    expect(lateCountCorrection(lines, { ...late, at: at('10:00') })?.countLineId).toBe('a');
  });

  it('BR-MRT-05 sales during the count are not part of the difference: lines counted at different times', () => {
    const ledger = [
      entry({
        type: 'receipt',
        at: at('07:00'),
        quantityMilli: units(20),
        costMillikobo: perUnit(50),
      }),
      entry({ type: 'sale', at: at('10:10'), quantityMilli: -units(4) }),
    ];
    expect(countDifferenceMilli(units(20), onHandIn(ledger), at('10:00'))).toBe(0n);
    expect(countDifferenceMilli(units(16), onHandIn(ledger), at('10:20'))).toBe(0n);
  });

  it('INV-06 the items where two blind counters differ, or only one counted, go to a recount', () => {
    const first = new Map([
      ['water', units(10)],
      ['bread', units(4)],
      ['oil', units(2)],
    ]);
    const second = new Map([
      ['water', units(10)],
      ['bread', units(5)],
      ['soap', units(1)],
    ]);
    expect(countersDisagree(first, second)).toEqual(['bread', 'oil', 'soap']);
  });

  it('INV-06 the count limit is the sum of the differences without their signs: +₦15,000 and −₦15,000 is ₦30,000', () => {
    const value = adjustmentValue([
      { quantityMilli: units(10), averageMillikobo: perUnit(1500) },
      { quantityMilli: -units(5), averageMillikobo: perUnit(3000) },
      { quantityMilli: 0n, averageMillikobo: null },
    ]);
    expect(value).toEqual({ valueKobo: naira(30_000), costMissing: false });
    expect(countNeedsApproval(value, DEFAULT_ADJUSTMENT_LIMIT_KOBO)).toBe(true);
    expect(
      countNeedsApproval(
        { valueKobo: naira(20_000), costMissing: false },
        DEFAULT_ADJUSTMENT_LIMIT_KOBO,
      ),
    ).toBe(false);
    expect(
      countNeedsApproval(
        { valueKobo: naira(20_000) + 1n, costMissing: false },
        DEFAULT_ADJUSTMENT_LIMIT_KOBO,
      ),
    ).toBe(true);
  });

  it('INV-06 a difference on an item with no cost always needs approval', () => {
    const value = adjustmentValue([{ quantityMilli: -units(1), averageMillikobo: null }]);
    expect(value).toEqual({ valueKobo: 0n, costMissing: true });
    expect(countNeedsApproval(value, DEFAULT_ADJUSTMENT_LIMIT_KOBO)).toBe(true);
  });

  it('INV-06 an opening count always needs approval, even when its differences are worth nothing', () => {
    const nothing = { valueKobo: 0n, costMissing: false };
    expect(countNeedsApproval(nothing, DEFAULT_ADJUSTMENT_LIMIT_KOBO, true)).toBe(true);
    expect(countNeedsApproval(nothing, DEFAULT_ADJUSTMENT_LIMIT_KOBO, false)).toBe(false);
  });

  it('INV-06 ROLE-03 a manager approves within the limit only, and never with a cost missing', () => {
    expect(
      withinApprovalLimit(
        { valueKobo: naira(20_000), costMissing: false },
        DEFAULT_ADJUSTMENT_LIMIT_KOBO,
      ),
    ).toBe(true);
    expect(
      withinApprovalLimit(
        { valueKobo: naira(20_000) + 1n, costMissing: false },
        DEFAULT_ADJUSTMENT_LIMIT_KOBO,
      ),
    ).toBe(false);
    expect(
      withinApprovalLimit({ valueKobo: 0n, costMissing: true }, DEFAULT_ADJUSTMENT_LIMIT_KOBO),
    ).toBe(false);
  });

  it('INV-06 the value is rounded once for the whole count, not per line', () => {
    // Three lines of ⅓ kobo a unit: 0.333 + 0.333 + 0.333 kobo rounds to 1 kobo, not 0.
    const third = 333n;
    const value = adjustmentValue([
      { quantityMilli: units(1), averageMillikobo: third },
      { quantityMilli: units(1), averageMillikobo: third },
      { quantityMilli: -units(1), averageMillikobo: third },
    ]);
    expect(value.valueKobo).toBe(1n);
  });
});

describe('BR-MRT-01 average cost per station and item', () => {
  it('BR-MRT-02 BR-MRT-01 a carton is divided by its factor once, half-up', () => {
    // A carton of 24 at ₦5,000: ₦208.333… a bottle, kept in millikobo.
    expect(packUnitCostMillikobo(naira(5000), units(24))).toBe(20_833_333n);
    // A pack of 12 at ₦4,200 is exactly ₦350 a bottle.
    expect(packUnitCostMillikobo(naira(4200), units(12))).toBe(perUnit(350));
    // ⅔ kobo rounds up: 2 kobo over 3 units.
    expect(packUnitCostMillikobo(2n, units(3))).toBe(667n);
    expect(() => packUnitCostMillikobo(1n, 0n)).toThrow(RangeError);
  });

  it('BR-MRT-01 a worked example: two receipts weighted, a sale in between', () => {
    const ledger = [
      entry({
        type: 'receipt',
        at: at('08:00'),
        quantityMilli: units(24),
        costMillikobo: perUnit(200),
      }),
      entry({ type: 'sale', at: at('09:00'), quantityMilli: -units(4) }),
      // 20 left at ₦200; 12 more at ₦250: (20×200 + 12×250) ÷ 32 = ₦218.75.
      entry({
        type: 'receipt',
        at: at('10:00'),
        quantityMilli: units(12),
        costMillikobo: perUnit(250),
      }),
    ];
    const position = positionAt(ledger, IKEJA);
    expect(position).toEqual({ onHandMilli: units(32), averageMillikobo: perUnit(218.75) });
    expect(positionValueKobo(position)).toBe(naira(7000));
  });

  it('BR-MRT-01 with stock at zero or below, the average becomes the receipt cost', () => {
    const ledger = [
      entry({
        type: 'receipt',
        at: at('08:00'),
        quantityMilli: units(5),
        costMillikobo: perUnit(100),
      }),
      entry({ type: 'sale', at: at('09:00'), quantityMilli: -units(7) }),
      entry({
        type: 'receipt',
        at: at('10:00'),
        quantityMilli: units(10),
        costMillikobo: perUnit(130),
      }),
    ];
    expect(positionAt(ledger, IKEJA)).toEqual({
      onHandMilli: units(8),
      averageMillikobo: perUnit(130),
    });
  });

  it('BR-MRT-01 INV-13 an item never received at a price shows Cost missing, never ₦0', () => {
    const ledger = [
      entry({ type: 'opening', at: at('07:00'), quantityMilli: units(6), costMillikobo: null }),
      entry({ type: 'sale', at: at('09:00'), quantityMilli: -units(1) }),
    ];
    const position = positionAt(ledger, IKEJA);
    expect(position).toEqual({ onHandMilli: units(5), averageMillikobo: null });
    expect(positionValueKobo(position)).toBeNull();
    // Nothing at all, nothing to value.
    expect(positionValueKobo(positionAt([], IKEJA))).toBe(0n);
  });

  it('BR-MRT-01 a receipt with a missing price adds stock and keeps the average', () => {
    const ledger = [
      entry({
        type: 'receipt',
        at: at('08:00'),
        quantityMilli: units(10),
        costMillikobo: perUnit(100),
      }),
      entry({ type: 'receipt', at: at('09:00'), quantityMilli: units(10), costMillikobo: null }),
    ];
    expect(positionAt(ledger, IKEJA)).toEqual({
      onHandMilli: units(20),
      averageMillikobo: perUnit(100),
    });
  });

  it('BR-MRT-01 a late upload is placed by when it happened, so the average does not depend on arrival', () => {
    const early = entry({
      type: 'receipt',
      at: at('08:00'),
      quantityMilli: units(10),
      costMillikobo: perUnit(100),
    });
    const sale = entry({ type: 'sale', at: at('09:00'), quantityMilli: -units(10) });
    const later = entry({
      type: 'receipt',
      at: at('10:00'),
      quantityMilli: units(10),
      costMillikobo: perUnit(160),
    });
    // Arrived: receipt, receipt, then the offline sale. Happened: receipt, sale, receipt.
    const position = positionAt([early, later, sale], IKEJA);
    // Stock was 0 when the second receipt came, so the average is its cost, not (100+160)÷2.
    expect(position).toEqual({ onHandMilli: units(10), averageMillikobo: perUnit(160) });
    expect(positionAt([sale, later, early], IKEJA)).toEqual(position);
  });

  it('BR-MRT-01 a reversal counts at the time of the entry it reverses, and the average is as if neither happened', () => {
    const good = entry({
      id: 'r1',
      type: 'receipt',
      at: at('08:00'),
      quantityMilli: units(10),
      costMillikobo: perUnit(100),
    });
    const wrong = entry({
      id: 'r2',
      type: 'receipt',
      at: at('09:00'),
      quantityMilli: units(10),
      costMillikobo: perUnit(300),
    });
    const sale = entry({ id: 's1', type: 'sale', at: at('11:00'), quantityMilli: -units(5) });
    // Reversed at 15:00, but it counts at 09:00.
    const reversal = entry({
      id: 'v1',
      type: 'reversal',
      at: at('15:00'),
      quantityMilli: -units(10),
      reversesId: 'r2',
    });
    const ledger = [good, wrong, sale, reversal];
    expect(positionAt(ledger, IKEJA)).toEqual({
      onHandMilli: units(5),
      averageMillikobo: perUnit(100),
    });
    expect(stockAt(ledger, IKEJA, at('10:00'))).toBe(units(10));
    expect(inStockOrder(ledger).map((e) => e.id)).toEqual(['r1', 'r2', 'v1', 's1']);
    // Entered again correctly at its own time, the average is weighted from there.
    const again = entry({
      id: 'r3',
      type: 'receipt',
      at: at('09:00'),
      quantityMilli: units(10),
      costMillikobo: perUnit(130),
    });
    expect(positionAt([...ledger, again], IKEJA)).toEqual({
      onHandMilli: units(15),
      averageMillikobo: perUnit(115),
    });
  });

  it('BR-MRT-01 each station has its own average', () => {
    const ledger = [
      entry({
        type: 'receipt',
        at: at('08:00'),
        quantityMilli: units(10),
        costMillikobo: perUnit(100),
      }),
      entry({
        stationId: LEKKI,
        type: 'receipt',
        at: at('08:00'),
        quantityMilli: units(10),
        costMillikobo: perUnit(120),
      }),
    ];
    const { stations } = replayStock(ledger);
    expect(stations.get(IKEJA)?.averageMillikobo).toBe(perUnit(100));
    expect(stations.get(LEKKI)?.averageMillikobo).toBe(perUnit(120));
  });

  it('INV-13 the valuation at a past date uses only what had happened by then', () => {
    const ledger = [
      entry({
        type: 'receipt',
        at: at('08:00', '2026-12-01'),
        quantityMilli: units(10),
        costMillikobo: perUnit(100),
      }),
      entry({
        type: 'receipt',
        at: at('08:00', '2026-12-20'),
        quantityMilli: units(10),
        costMillikobo: perUnit(200),
      }),
    ];
    const then = positionAt(ledger, IKEJA, at('23:59', '2026-12-15'));
    expect(then).toEqual({ onHandMilli: units(10), averageMillikobo: perUnit(100) });
    expect(positionValueKobo(then)).toBe(naira(1000));
    expect(positionValueKobo(positionAt(ledger, IKEJA))).toBe(naira(3000));
  });

  it('INV-13 a station valuation totals the items whose cost is known and counts the ones missing, leaving out items with no stock', () => {
    // Water: 10 at ₦100 on the 1st, 4 sold on the 10th. Biscuits: 5 from an opening count with no cost.
    // Juice: received and all sold. Lekki's water is not Ikeja's.
    const items = new Map<string, StockEvent[]>([
      [
        'water',
        [
          entry({
            type: 'receipt',
            at: at('08:00', '2026-12-01'),
            quantityMilli: units(10),
            costMillikobo: perUnit(100),
          }),
          entry({ type: 'sale', at: at('09:00', '2026-12-10'), quantityMilli: -units(4) }),
          entry({
            stationId: LEKKI,
            type: 'receipt',
            at: at('08:00', '2026-12-01'),
            quantityMilli: units(50),
            costMillikobo: perUnit(90),
          }),
        ],
      ],
      [
        'biscuits',
        [entry({ type: 'opening', at: at('07:00', '2026-12-01'), quantityMilli: units(5) })],
      ],
      [
        'juice',
        [
          entry({
            type: 'receipt',
            at: at('08:00', '2026-12-02'),
            quantityMilli: units(2),
            costMillikobo: perUnit(300),
          }),
          entry({ type: 'sale', at: at('10:00', '2026-12-02'), quantityMilli: -units(2) }),
        ],
      ],
    ]);
    const now = stockValuation(positionsIn(items));
    expect([...now.items.keys()].sort()).toEqual(['biscuits', 'water']);
    expect(now.items.get('water')).toEqual({
      onHandMilli: units(6),
      averageMillikobo: perUnit(100),
      valueKobo: naira(600),
    });
    expect(now.items.get('biscuits')?.valueKobo).toBeNull();
    expect(now.totalKobo).toBe(naira(600));
    expect(now.costMissing).toBe(1);
    // On the 5th, before the sale: 10 waters, and the juice was all sold on the 2nd.
    const then = stockValuation(positionsIn(items, at('04:59', '2026-12-06')));
    expect(then.items.get('water')?.valueKobo).toBe(naira(1000));
    expect(then.totalKobo).toBe(naira(1000));
    // Before anything happened, nothing is valued.
    const before = stockValuation(positionsIn(items, at('06:00', '2026-11-30')));
    expect(before).toEqual({ items: new Map(), totalKobo: 0n, costMissing: 0 });
  });

  it('INV-01 the movements of an item at a station run in the order they count, the last balance being stock on hand', () => {
    const ledger = [
      entry({
        id: 'm1',
        type: 'receipt',
        at: at('08:00'),
        quantityMilli: units(10),
        costMillikobo: perUnit(100),
      }),
      entry({ id: 'm3', type: 'sale', at: at('11:00'), quantityMilli: -units(2) }),
      // A sale reversed later still counts at 09:00, its original's time.
      entry({ id: 'm2', type: 'sale', at: at('09:00'), quantityMilli: -units(1) }),
      entry({
        id: 'm4',
        type: 'reversal',
        at: at('12:00'),
        quantityMilli: units(1),
        reversesId: 'm2',
      }),
      entry({
        id: 'm5',
        stationId: LEKKI,
        type: 'sale',
        at: at('10:00'),
        quantityMilli: -units(7),
      }),
    ];
    const moves = stockMovements(ledger, IKEJA);
    expect(moves.map((move) => [move.event.id, move.onHandAfterMilli])).toEqual([
      ['m1', units(10)],
      ['m2', units(9)],
      ['m4', units(10)],
      ['m3', units(8)],
    ]);
    expect(moves[2]?.countsAt).toEqual(at('09:00'));
    expect(moves.at(-1)?.onHandAfterMilli).toBe(stockAt(ledger, IKEJA, at('23:00')));
  });
});

describe('BR-MRT-03 a drum opened into litres', () => {
  const drums = [
    entry({
      type: 'receipt',
      at: at('08:00'),
      quantityMilli: units(3),
      costMillikobo: packUnitCostMillikobo(35_000_001n, 1_000n),
    }),
    entry({ id: 'out', type: 'drum_out', at: at('09:00'), quantityMilli: -units(1) }),
  ];

  it('BR-MRT-03 the litres come in worth what the drum was, to the kobo, also where it does not divide', () => {
    const out = stockSteps(drums).find((step) => step.event.id === 'out')!;
    expect(out.valueKobo).toBe(-35_000_001n);
    const [into] = stockSteps([
      entry({
        type: 'drum_in',
        at: at('09:00'),
        quantityMilli: units(208),
        totalKobo: -out.valueKobo!,
      }),
    ]);
    // ₦350,000.01 in 208 litres is ₦1,682.69235… a litre.
    expect(into).toMatchObject({
      valueKobo: 35_000_001n,
      revaluedKobo: 0n,
      unitCostMillikobo: 168_269_236n,
      after: { onHandMilli: units(208), averageMillikobo: 168_269_236n },
    });
  });

  it('BR-MRT-03 BR-MRT-01 litres already there are averaged with what the drum was worth', () => {
    const steps = stockSteps([
      entry({
        type: 'receipt',
        at: at('08:00'),
        quantityMilli: units(92),
        costMillikobo: perUnit(1_000),
      }),
      entry({
        type: 'drum_in',
        at: at('09:00'),
        quantityMilli: units(208),
        totalKobo: 35_000_000n,
      }),
    ]);
    // (92 × ₦1,000 + ₦350,000) ÷ 300 = ₦1,473.33333.
    expect(steps[1]!.after).toEqual({ onHandMilli: units(300), averageMillikobo: 147_333_333n });
    expect(steps[1]!.valueKobo).toBe(35_000_000n);
  });

  it('BR-MRT-03 a drum with no known cost adds its litres and keeps their average', () => {
    const steps = stockSteps([
      entry({
        type: 'receipt',
        at: at('08:00'),
        quantityMilli: units(10),
        costMillikobo: perUnit(1_000),
      }),
      entry({ type: 'drum_in', at: at('09:00'), quantityMilli: units(208), totalKobo: null }),
    ]);
    expect(steps[1]).toMatchObject({
      valueKobo: null,
      after: { onHandMilli: units(218), averageMillikobo: perUnit(1_000) },
    });
  });

  it('BR-MRT-03 BR-MRT-02 only whole drums are opened, each into its fixed litres', () => {
    expect(openedLitresMilli(2_000n, 208_000n)).toBe(416_000n);
    for (const drumsMilli of [0n, -1_000n, 1_500n])
      expect(() => openedLitresMilli(drumsMilli, 208_000n)).toThrow('whole drums');
    expect(() => openedLitresMilli(1_000n, 0n)).toThrow('more than zero');
    expect(['litre', 'Litres', ' L '].every(isLitreUnit)).toBe(true);
    expect(['bottle', 'kg', 'drum'].some(isLitreUnit)).toBe(false);
  });
});

describe('INV-10 transfers between stations', () => {
  it('INV-10 BR-MRT-01 stock enters the receiver at the sender’s average when it left', () => {
    const ledger = [
      entry({
        type: 'receipt',
        at: at('08:00'),
        quantityMilli: units(10),
        costMillikobo: perUnit(100),
      }),
      entry({
        id: 'out',
        type: 'transfer_out',
        at: at('09:00'),
        quantityMilli: -units(4),
        transferId: 't1',
      }),
      // The sender's average moves after sending; the transfer keeps ₦100.
      entry({
        type: 'receipt',
        at: at('10:00'),
        quantityMilli: units(6),
        costMillikobo: perUnit(200),
      }),
      entry({
        stationId: LEKKI,
        type: 'receipt',
        at: at('07:00'),
        quantityMilli: units(4),
        costMillikobo: perUnit(150),
      }),
      entry({
        id: 'in',
        stationId: LEKKI,
        type: 'transfer_in',
        at: at('12:00'),
        quantityMilli: units(4),
        transferId: 't1',
      }),
    ];
    const { stations, transferCosts } = replayStock(ledger);
    expect(transferCosts.get('t1')).toBe(perUnit(100));
    expect(stations.get(IKEJA)).toEqual({ onHandMilli: units(12), averageMillikobo: perUnit(150) });
    expect(stations.get(LEKKI)).toEqual({ onHandMilli: units(8), averageMillikobo: perUnit(125) });
  });

  it('INV-10 goods on the way are in neither station’s stock until received', () => {
    const ledger = [
      entry({
        type: 'receipt',
        at: at('08:00'),
        quantityMilli: units(10),
        costMillikobo: perUnit(100),
      }),
      entry({ type: 'transfer_out', at: at('09:00'), quantityMilli: -units(4), transferId: 't1' }),
    ];
    expect(stockAt(ledger, IKEJA, at('09:30'))).toBe(units(6));
    expect(stockAt(ledger, LEKKI, at('09:30'))).toBe(0n);
  });

  it('INV-10 a receipt dated before its sending (a wrong phone clock) still counts after the sending', () => {
    const ledger = [
      entry({
        type: 'receipt',
        at: at('08:00'),
        quantityMilli: units(10),
        costMillikobo: perUnit(100),
      }),
      entry({
        id: 'in',
        stationId: LEKKI,
        type: 'transfer_in',
        at: at('08:30'),
        quantityMilli: units(4),
        transferId: 't1',
      }),
      entry({
        id: 'out',
        type: 'transfer_out',
        at: at('09:00'),
        quantityMilli: -units(4),
        transferId: 't1',
      }),
    ];
    expect(replayStock(ledger).stations.get(LEKKI)).toEqual({
      onHandMilli: units(4),
      averageMillikobo: perUnit(100),
    });
    expect(stockAt(ledger, LEKKI, at('08:45'))).toBe(0n);
  });

  it('INV-10 an arrival is received, or received with differences when a line came short or over', () => {
    const sent = [
      { productId: 'milo', sentMilli: units(12), receivedMilli: units(12) },
      { productId: 'oil', sentMilli: units(6), receivedMilli: units(6) },
    ];
    expect(transferArrivalStatus(sent)).toBe('received');
    expect(transferDifferences(sent)).toEqual([]);
    const short = [sent[0]!, { productId: 'oil', sentMilli: units(6), receivedMilli: units(4) }];
    expect(transferArrivalStatus(short)).toBe('received_with_differences');
    expect(transferDifferences(short)).toEqual([{ productId: 'oil', differenceMilli: -units(2) }]);
    const over = [{ productId: 'milo', sentMilli: units(12), receivedMilli: units(13) }];
    expect(transferDifferences(over)).toEqual([{ productId: 'milo', differenceMilli: units(1) }]);
  });
});

describe('INV-04 receiving against an order line', () => {
  const order = { quantityMilli: units(10), factorMilli: units(12), unitCostKobo: naira(4200) };

  it('INV-04 exactly 10% above needs no approval; a little more does', () => {
    expect(
      receiptCheck(order, 0n, {
        quantityMilli: units(11),
        factorMilli: units(12),
        unitCostKobo: naira(4620),
      }),
    ).toEqual({
      quantityOver: false,
      costOver: false,
      needsApproval: false,
    });
    expect(
      receiptCheck(order, 0n, {
        quantityMilli: units(11),
        factorMilli: units(12),
        unitCostKobo: naira(4620) + 1n,
      }),
    ).toEqual({ quantityOver: false, costOver: true, needsApproval: true });
    // 133 bottles is more than 11 packs of 12 (132).
    expect(
      receiptCheck(order, 0n, {
        quantityMilli: units(133),
        factorMilli: units(1),
        unitCostKobo: naira(350),
      }).quantityOver,
    ).toBe(true);
  });

  it('INV-04 two part deliveries cannot slip past the 10% together', () => {
    // 6 packs received already (72 bottles in base thousandths), 6 more arrive: 12 of 10 ordered.
    const second = receiptCheck(order, units(72), {
      quantityMilli: units(6),
      factorMilli: units(12),
      unitCostKobo: naira(4200),
    });
    expect(second).toEqual({ quantityOver: true, costOver: false, needsApproval: true });
    // 5 more after 6 is 11: exactly 10% over, no approval.
    expect(
      receiptCheck(order, units(72), {
        quantityMilli: units(5),
        factorMilli: units(12),
        unitCostKobo: naira(4200),
      }).needsApproval,
    ).toBe(false);
  });

  it('INV-04 the cost is compared per base unit, whatever unit was received', () => {
    // ₦385 a bottle against ₦350 (₦4,200 ÷ 12) is exactly 10% over.
    expect(
      receiptCheck(order, 0n, {
        quantityMilli: units(12),
        factorMilli: units(1),
        unitCostKobo: naira(385),
      }).costOver,
    ).toBe(false);
    expect(
      receiptCheck(order, 0n, {
        quantityMilli: units(12),
        factorMilli: units(1),
        unitCostKobo: naira(385) + 1n,
      }).costOver,
    ).toBe(true);
  });
});

describe('INV-07 write-offs', () => {
  it('INV-07 a write-off needs approval above the limit, and theft or a missing cost always', () => {
    const small = adjustmentValue([{ quantityMilli: -units(2), averageMillikobo: perUnit(500) }]);
    expect(small.valueKobo).toBe(naira(1000));
    expect(writeOffNeedsApproval('damaged', small, DEFAULT_ADJUSTMENT_LIMIT_KOBO)).toBe(false);
    expect(writeOffNeedsApproval('theft', small, DEFAULT_ADJUSTMENT_LIMIT_KOBO)).toBe(true);
    const large = adjustmentValue([{ quantityMilli: -units(41), averageMillikobo: perUnit(500) }]);
    expect(writeOffNeedsApproval('expired', large, DEFAULT_ADJUSTMENT_LIMIT_KOBO)).toBe(true);
    const unknown = adjustmentValue([{ quantityMilli: -units(1), averageMillikobo: null }]);
    expect(writeOffNeedsApproval('internal_use', unknown, DEFAULT_ADJUSTMENT_LIMIT_KOBO)).toBe(
      true,
    );
  });
});

describe('INV-09 batches, first expiry first out', () => {
  const batch = (
    id: string,
    hhmm: string,
    n: number,
    key: string,
    expiresOn: string,
  ): BatchEvent => ({
    id,
    at: at(hhmm),
    quantityMilli: units(n),
    batch: { key, expiresOn },
  });
  const sale = (id: string, hhmm: string, n: number): BatchEvent => ({
    id,
    at: at(hhmm),
    quantityMilli: -units(n),
  });

  it('INV-09 sales take the batch that expires first, then the next', () => {
    const { batches, taken, unbatchedMilli } = replayBatches([
      batch('r1', '08:00', 10, 'B-LATE', '2027-03-01'),
      batch('r2', '08:30', 5, 'B-SOON', '2027-01-10'),
      sale('s1', '09:00', 7),
    ]);
    expect(taken.get('s1')).toEqual([
      { key: 'B-SOON', quantityMilli: units(5) },
      { key: 'B-LATE', quantityMilli: units(2) },
    ]);
    expect(batches).toEqual([
      { key: 'B-SOON', expiresOn: '2027-01-10', remainingMilli: 0n },
      { key: 'B-LATE', expiresOn: '2027-03-01', remainingMilli: units(8) },
    ]);
    expect(unbatchedMilli).toBe(0n);
  });

  it('INV-09 a batch received after a sale was not there for it, and selling is never blocked', () => {
    const { batches, unbatchedMilli } = replayBatches([
      sale('s1', '08:00', 3),
      batch('r1', '09:00', 10, 'B1', '2027-01-10'),
    ]);
    expect(unbatchedMilli).toBe(-units(3));
    expect(batches[0]?.remainingMilli).toBe(units(10));
  });

  it('INV-09 stock that came back without a batch is sold last', () => {
    const { taken, unbatchedMilli } = replayBatches([
      { id: 'ret', at: at('07:00'), quantityMilli: units(2) },
      batch('r1', '08:00', 3, 'B1', '2027-01-10'),
      sale('s1', '09:00', 4),
    ]);
    expect(taken.get('s1')).toEqual([{ key: 'B1', quantityMilli: units(3) }]);
    expect(unbatchedMilli).toBe(units(1));
  });

  it('INV-09 a reversed receipt takes its own batch back', () => {
    const { batches } = replayBatches([
      batch('r1', '08:00', 5, 'B-SOON', '2027-01-10'),
      batch('r2', '08:30', 5, 'B-LATE', '2027-03-01'),
      {
        id: 'v2',
        at: at('08:30'),
        quantityMilli: -units(5),
        batch: { key: 'B-LATE', expiresOn: '2027-03-01' },
      },
    ]);
    expect(batches.map((b) => [b.key, b.remainingMilli])).toEqual([
      ['B-SOON', units(5)],
      ['B-LATE', 0n],
    ]);
  });

  it('INV-09 near expiry lists batches with stock expiring within 30 days, expired ones too', () => {
    const balances = [
      { key: 'gone', expiresOn: '2026-12-20', remainingMilli: 0n },
      { key: 'expired', expiresOn: '2026-12-27', remainingMilli: units(1) },
      { key: 'day30', expiresOn: '2027-01-28', remainingMilli: units(2) },
      { key: 'day31', expiresOn: '2027-01-29', remainingMilli: units(2) },
    ];
    expect(nearExpiry(balances, '2026-12-29').map((b) => b.key)).toEqual(['expired', 'day30']);
    expect(nearExpiry(balances, '2026-12-29', 31).map((b) => b.key)).toEqual([
      'expired',
      'day30',
      'day31',
    ]);
  });
});

describe('INV-08 low stock and reorder', () => {
  it('INV-08 the alert fires at or below the reorder level', () => {
    expect(isLowStock(units(5), units(5))).toBe(true);
    expect(isLowStock(units(6), units(5))).toBe(false);
  });

  it('INV-08 the suggestion reaches the target in whole packs; twice the reorder level until a target is set', () => {
    // Level 24, no target: 48. On hand 20: 28 short, in packs of 12 is 3 packs.
    expect(
      reorderPacks({
        onHandMilli: units(20),
        reorderLevelMilli: units(24),
        targetLevelMilli: null,
        packFactorMilli: units(12),
      }),
    ).toBe(3n);
    expect(
      reorderPacks({
        onHandMilli: units(20),
        reorderLevelMilli: units(24),
        targetLevelMilli: units(44),
        packFactorMilli: units(12),
      }),
    ).toBe(2n);
    // Negative stock: everything to the target.
    expect(
      reorderPacks({
        onHandMilli: -units(4),
        reorderLevelMilli: units(24),
        targetLevelMilli: null,
        packFactorMilli: units(12),
      }),
    ).toBe(5n);
    // Above the level: nothing.
    expect(
      reorderPacks({
        onHandMilli: units(25),
        reorderLevelMilli: units(24),
        targetLevelMilli: null,
        packFactorMilli: units(12),
      }),
    ).toBe(0n);
  });
});

describe('purchase orders', () => {
  it('INV-02 numbers an order PO-00001 and totals its rounded lines', () => {
    expect(purchaseOrderNumber(1)).toBe('PO-00001');
    expect(purchaseOrderNumber(123456)).toBe('PO-123456');
    // 2.5 cartons at ₦1,234.55 is ₦3,086.375, rounded half-up once to ₦3,086.38.
    expect(orderLineTotalKobo(2_500n, 123_455n)).toBe(308_638n);
    expect(
      orderTotalKobo([
        { quantityMilli: 2_500n, unitCostKobo: 123_455n },
        { quantityMilli: 12_000n, unitCostKobo: 25_000n },
      ]),
    ).toBe(308_638n + 300_000n);
  });
});

describe('INV-03 receipts against an order', () => {
  it('INV-03 an order is partly received after part of it, received when every line has had enough', () => {
    const line = (ordered: number, received: number) => ({
      orderedBaseMilli: units(ordered),
      receivedBaseMilli: units(received),
    });
    expect(orderStatusAfterReceipts([line(24, 0), line(12, 0)])).toBe('sent');
    expect(orderStatusAfterReceipts([line(24, 10), line(12, 0)])).toBe('partly_received');
    expect(orderStatusAfterReceipts([line(24, 24), line(12, 11)])).toBe('partly_received');
    // More than ordered (approved above 10%) still counts as received.
    expect(orderStatusAfterReceipts([line(24, 30), line(12, 12)])).toBe('received');
    expect(orderStatusAfterReceipts([])).toBe('sent');
  });

  it('INV-03 a receipt line costs its quantity times the unit cost, rounded once', () => {
    // 1.5 cartons at ₦5,000.01 is ₦7,500.015, half-up to ₦7,500.02.
    expect(receiptLineTotalKobo(1_500n, 500_001n)).toBe(750_002n);
    expect(receiptLineTotalKobo(units(3), naira(250))).toBe(naira(750));
  });
});

describe('INV-06 the figure that stands for an item of a count', () => {
  // 50 received at 08:00; 3 sold at 10:30.
  const ledger = () => [
    entry({
      type: 'receipt',
      at: at('08:00'),
      quantityMilli: units(50),
      costMillikobo: perUnit(100),
    }),
    entry({ type: 'sale', at: at('10:30'), quantityMilli: -units(3) }),
  ];
  const counted = (
    id: string,
    countedBy: string,
    n: number,
    hhmm: string,
    round: 1 | 2 = 1,
  ): CountEntry => ({ id, round, countedBy, countedMilli: units(n), countedAt: at(hhmm) });
  const single = { doubleCount: false, recountDifferences: false };
  const double = { doubleCount: true, recountDifferences: false };

  it('INV-06 an item nobody counted is not counted', () => {
    expect(countItemOutcome([], single, onHandIn(ledger())).state).toBe('not_counted');
  });

  it('INV-06 BR-MRT-05 a single count stands, its difference taken at the moment it was counted', () => {
    const outcome = countItemOutcome(
      [counted('a', 'ada', 46, '11:00')],
      single,
      onHandIn(ledger()),
    );
    expect(outcome).toMatchObject({ state: 'ready', differenceMilli: -units(1) });
  });

  it("INV-06 a counter's latest figure stands over their earlier one", () => {
    const outcome = countItemOutcome(
      [counted('a', 'ada', 40, '11:00'), counted('b', 'ada', 47, '11:05')],
      single,
      onHandIn(ledger()),
    );
    expect(outcome.entry?.id).toBe('b');
    expect(outcome.differenceMilli).toBe(0n);
  });

  it('INV-06 a double count waits for a second person', () => {
    const outcome = countItemOutcome(
      [counted('a', 'ada', 47, '11:00'), counted('b', 'ada', 47, '11:05')],
      double,
      onHandIn(ledger()),
    );
    expect(outcome.state).toBe('second_count');
  });

  it('INV-06 BR-MRT-05 two counters agree when a sale between their counts explains the gap', () => {
    // Ada counts 50 at 10:00; 3 are sold at 10:30; Bayo counts 47 at 11:00. Both match the ledger.
    const outcome = countItemOutcome(
      [counted('a', 'ada', 50, '10:00'), counted('b', 'bayo', 47, '11:00')],
      double,
      onHandIn(ledger()),
    );
    expect(outcome).toMatchObject({ state: 'ready', differenceMilli: 0n });
    expect(outcome.entry?.id).toBe('b');
  });

  it('INV-06 two counters who differ send the item to a blind recount, which settles it', () => {
    const first = [counted('a', 'ada', 46, '11:00'), counted('b', 'bayo', 45, '11:10')];
    expect(countItemOutcome(first, double, onHandIn(ledger())).state).toBe('recount');
    const recounted = countItemOutcome(
      [...first, counted('c', 'ada', 45, '11:20', 2)],
      double,
      onHandIn(ledger()),
    );
    expect(recounted).toMatchObject({ state: 'ready', differenceMilli: -units(2) });
  });

  it('INV-06 with recount of differences, an item that differs from the ledger is counted again', () => {
    const options = { doubleCount: false, recountDifferences: true };
    expect(
      countItemOutcome([counted('a', 'ada', 45, '11:00')], options, onHandIn(ledger())).state,
    ).toBe('recount');
    expect(
      countItemOutcome([counted('a', 'ada', 47, '11:00')], options, onHandIn(ledger())).state,
    ).toBe('ready');
    expect(
      countItemOutcome(
        [counted('a', 'ada', 45, '11:00'), counted('b', 'bayo', 44, '11:30', 2)],
        options,
        onHandIn(ledger()),
      ),
    ).toMatchObject({ state: 'ready', differenceMilli: -units(3) });
  });
});

describe('stock digests (INV-08, INV-09)', () => {
  // Lagos is UTC+1; a 06:00 day start makes the digest 06:30 Lagos, 05:30Z.
  it('INV-08 sends the low-stock digest 30 minutes after the trading day starts, every day', () => {
    expect(stockDigestAt('2026-12-30', '06:00').toISOString()).toBe('2026-12-30T05:30:00.000Z');
    expect(dueStockDigests(new Date('2026-12-30T04:59:59Z'), '06:00')).toEqual({
      tradingDay: '2026-12-29',
      lowStock: true,
      nearExpiry: false,
    });
    expect(dueStockDigests(new Date('2026-12-30T04:00:00Z'), '06:00').tradingDay).toBe(
      '2026-12-29',
    );
    expect(dueStockDigests(new Date('2026-12-30T05:30:00Z'), '06:00')).toEqual({
      tradingDay: '2026-12-30',
      lowStock: true,
      nearExpiry: false,
    });
  });

  it('INV-08 sends nothing between the day start and the digest time', () => {
    expect(dueStockDigests(new Date('2026-12-30T05:10:00Z'), '06:00')).toEqual({
      tradingDay: '2026-12-30',
      lowStock: false,
      nearExpiry: false,
    });
  });

  it('INV-09 sends the near-expiry digest on Mondays only', () => {
    expect(isMonday('2026-12-28')).toBe(true);
    expect(isMonday('2026-12-29')).toBe(false);
    expect(dueStockDigests(new Date('2026-12-28T09:00:00Z'), '06:00')).toEqual({
      tradingDay: '2026-12-28',
      lowStock: true,
      nearExpiry: true,
    });
  });

  it('INV-08 comes back at the next digest time', () => {
    expect(nextStockDigest(new Date('2026-12-30T05:10:00Z'), '06:00').toISOString()).toBe(
      '2026-12-30T05:30:00.000Z',
    );
    expect(nextStockDigest(new Date('2026-12-30T05:30:00Z'), '06:00').toISOString()).toBe(
      '2026-12-31T05:30:00.000Z',
    );
    expect(nextStockDigest(new Date('2026-12-30T22:00:00Z'), '06:00').toISOString()).toBe(
      '2026-12-31T05:30:00.000Z',
    );
  });
});

describe('supplier invoices and ageing (INV-12)', () => {
  it('INV-12 an invoice is due on its date plus the supplier terms, across months and years', () => {
    expect(invoiceDueOn('2026-12-30', 0)).toBe('2026-12-30');
    expect(invoiceDueOn('2026-12-30', 30)).toBe('2027-01-29');
    expect(invoiceDueOn('2027-02-15', 14)).toBe('2027-03-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });

  it('INV-12 an invoice is worth its receipt lines, each rounded once', () => {
    // 2.5 packs at ₦1,234.55 = ₦3,086.375 → ₦3,086.38; 3 loaves at ₦500 = ₦1,500.
    expect(
      receiptValueKobo([
        { quantityMilli: 2500n, unitCostKobo: 123455n },
        { quantityMilli: 3000n, unitCostKobo: 50000n },
      ]),
    ).toBe(308638n + 150000n);
  });

  it('INV-12 an invoice is worth its receipts plus the charges, less the discounts, and never below zero', () => {
    const delivery = { kind: 'delivery', amountKobo: 50_000n } as const;
    const other = { kind: 'other', amountKobo: 1_250n } as const;
    const discount = (amountKobo: bigint) => ({ kind: 'discount', amountKobo }) as const;
    expect(supplierInvoiceKobo([240_000n, 75_250n], [])).toBe(315_250n);
    expect(supplierInvoiceKobo([240_000n, 75_250n], [delivery, discount(15_000n), other])).toBe(
      351_500n,
    );
    expect(supplierInvoiceKobo([240_000n], [discount(240_000n)])).toBe(0n);
    expect(supplierInvoiceKobo([240_000n], [discount(290_001n), delivery])).toBeNull();
  });

  it('INV-12 ages what is owed: not due, 1–30, 31–60, 61–90 and over 90 days past due', () => {
    const today = '2026-12-30';
    expect(daysOverdue('2026-12-30', today)).toBe(0);
    expect(ageingBucket('2026-12-30', today)).toBe('not_due');
    expect(ageingBucket('2027-01-05', today)).toBe('not_due');
    expect(ageingBucket('2026-12-29', today)).toBe('days_1_30');
    expect(ageingBucket('2026-11-30', today)).toBe('days_1_30');
    expect(ageingBucket('2026-11-29', today)).toBe('days_31_60');
    expect(ageingBucket('2026-10-31', today)).toBe('days_31_60');
    expect(ageingBucket('2026-10-30', today)).toBe('days_61_90');
    expect(ageingBucket('2026-10-01', today)).toBe('days_61_90');
    expect(ageingBucket('2026-09-30', today)).toBe('over_90');
    expect(
      supplierAgeing(
        [
          { dueOn: '2027-01-10', outstandingKobo: 100_00n },
          { dueOn: '2026-12-01', outstandingKobo: 50_00n },
          { dueOn: '2026-12-20', outstandingKobo: 25_00n },
          { dueOn: '2026-06-01', outstandingKobo: 0n },
          { dueOn: '2026-06-01', outstandingKobo: 7n },
        ],
        today,
      ),
    ).toEqual({
      not_due: 100_00n,
      days_1_30: 75_00n,
      days_31_60: 0n,
      days_61_90: 0n,
      over_90: 7n,
    });
  });
});

describe('an arrival far from what was sent', () => {
  it('INV-10 asks once about more than was sent, or nothing of what was sent; not about less', () => {
    expect(arrivalNeedsAsking(1_000n, 900_000n)).toBe(true);
    expect(arrivalNeedsAsking(6_000n, 0n)).toBe(true);
    expect(arrivalNeedsAsking(6_000n, 4_000n)).toBe(false);
    expect(arrivalNeedsAsking(6_000n, 6_000n)).toBe(false);
  });
});

describe('goods on the way from a station', () => {
  const ledger = () => [
    entry({
      type: 'receipt',
      at: at('08:00'),
      quantityMilli: units(10),
      costMillikobo: perUnit(100),
    }),
    entry({ type: 'transfer_out', at: at('09:00'), quantityMilli: -units(4), transferId: 't1' }),
    // The second receipt moves the average after t1 left: t1 keeps ₦100.
    entry({
      type: 'receipt',
      at: at('10:00'),
      quantityMilli: units(6),
      costMillikobo: perUnit(200),
    }),
    entry({ type: 'transfer_out', at: at('11:00'), quantityMilli: -units(2), transferId: 't2' }),
  ];

  it('INV-13 INV-10 values goods sent and not arrived at the cost they left with, outside the total', () => {
    const events = new Map([['water', ledger()]]);
    const now = onTheWayFrom(sentFrom(events, IKEJA, new Map()));
    // t1: 4 × ₦100; t2: 2 × ₦150 (the average of 6 at ₦100 and 6 at ₦200).
    expect(now.items.get('water')).toEqual({ quantityMilli: units(6), valueKobo: naira(700) });
    expect(now.totalKobo).toBe(naira(700));
    // The valuation total is untouched: 10 on hand at ₦150.
    expect(stockValuation(positionsIn(events)).totalKobo).toBe(naira(1_500));
  });

  it('INV-13 INV-10 a past day: sent by then and not arrived by then; arrived or later is not on the way', () => {
    const events = new Map([['water', ledger()]]);
    const arrivals = new Map([['t1', at('12:00')]]);
    expect(onTheWayFrom(sentFrom(events, IKEJA, arrivals), at('09:30')).items.get('water')).toEqual(
      {
        quantityMilli: units(4),
        valueKobo: naira(400),
      },
    );
    expect(onTheWayFrom(sentFrom(events, IKEJA, arrivals), at('12:00')).items.get('water')).toEqual(
      {
        quantityMilli: units(2),
        valueKobo: naira(300),
      },
    );
    expect(onTheWayFrom(sentFrom(events, IKEJA, arrivals), at('08:30')).items.size).toBe(0);
    // Not from the receiver's side.
    expect(onTheWayFrom(sentFrom(events, LEKKI, new Map())).items.size).toBe(0);
  });

  it('INV-13 INV-10 goods that left with no cost are "Cost missing", not ₦0', () => {
    const events = new Map([
      [
        'bread',
        [
          entry({ type: 'receipt', at: at('08:00'), quantityMilli: units(5), costMillikobo: null }),
          entry({
            type: 'transfer_out',
            at: at('09:00'),
            quantityMilli: -units(1),
            transferId: 't3',
          }),
        ],
      ],
    ]);
    const result = onTheWayFrom(sentFrom(events, IKEJA, new Map()));
    expect(result.items.get('bread')).toEqual({ quantityMilli: units(1), valueKobo: null });
    expect(result.costMissing).toBe(1);
    expect(result.totalKobo).toBe(0n);
  });
});

describe('taking back a transfer sent by mistake', () => {
  // 10 at ₦100; 4 sent at 09:00; a count at 10:00 finds the 6 left; a receipt of 6 at ₦200 at 11:00;
  // the 4 taken back at 12:00.
  const ledger = () => [
    entry({
      type: 'receipt',
      at: at('08:00'),
      quantityMilli: units(10),
      costMillikobo: perUnit(100),
    }),
    entry({ type: 'transfer_out', at: at('09:00'), quantityMilli: -units(4), transferId: 't1' }),
    entry({ type: 'count', at: at('10:00'), quantityMilli: 0n }),
    entry({
      type: 'receipt',
      at: at('11:00'),
      quantityMilli: units(6),
      costMillikobo: perUnit(200),
    }),
    entry({ type: 'transfer_back', at: at('12:00'), quantityMilli: units(4), transferId: 't1' }),
  ];

  it('INV-10 the goods come back when taken back, at the cost they left with; a count in between stands', () => {
    const events = ledger();
    // Before the take back: 6 + 6 = 12 at ₦150.
    expect(positionAt(events, IKEJA, at('11:30'))).toEqual({
      onHandMilli: units(12),
      averageMillikobo: perUnit(150),
    });
    // After: 16, the 4 back at ₦100: (12 × 150 + 4 × 100) ÷ 16 = ₦137.50.
    expect(positionAt(events, IKEJA)).toEqual({
      onHandMilli: units(16),
      averageMillikobo: perUnit(137.5),
    });
    // The count at 10:00 still saw 6.
    expect(stockAt(events, IKEJA, at('10:00'))).toBe(units(6));
  });

  it('INV-10 a transfer taken back is not on the way from then on, and was before', () => {
    const events = new Map([['water', ledger()]]);
    expect(
      onTheWayFrom(sentFrom(events, IKEJA, new Map()), at('11:59')).items.get('water'),
    ).toEqual({
      quantityMilli: units(4),
      valueKobo: naira(400),
    });
    expect(onTheWayFrom(sentFrom(events, IKEJA, new Map()), at('12:00')).items.size).toBe(0);
    expect(onTheWayFrom(sentFrom(events, IKEJA, new Map())).items.size).toBe(0);
  });
});

describe('ADR 0023 a replay from a moment on', () => {
  const SEED = 20270101;
  /** A small seeded generator (mulberry32), so a failure can be run again. */
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  it('INV-01 INV-13 from any moment, with the positions before it, gives the same steps as the whole ledger', () => {
    const next = random(SEED);
    const pick = (n: number) => Math.floor(next() * n);
    const minute = (n: number) => new Date(Date.UTC(2026, 11, 1) + n * 60_000);
    const station = () => (pick(3) === 0 ? LEKKI : IKEJA);
    const events: StockEvent[] = [];
    for (let n = 0; n < 400; n += 1) {
      const when = minute(pick(600));
      const quantity = BigInt(1 + pick(20_000));
      const kind = pick(10);
      const id = `n${String(pick(1_000_000)).padStart(6, '0')}-${n}`;
      const base = { id, stationId: station(), at: when };
      if (kind < 5) events.push({ ...base, type: 'sale', quantityMilli: -quantity });
      else if (kind < 7)
        events.push({
          ...base,
          type: 'receipt',
          quantityMilli: quantity * 3n,
          costMillikobo: pick(6) === 0 ? null : BigInt(1 + pick(50_000_000)),
        });
      else if (kind === 7) {
        const original = events[pick(events.length)];
        if (
          original &&
          original.type === 'receipt' &&
          !events.some((e) => e.reversesId === original.id)
        )
          events.push({
            ...original,
            id,
            type: 'reversal',
            quantityMilli: -original.quantityMilli,
            costMillikobo: undefined,
            reversesId: original.id,
          });
      } else {
        const transferId = `t${n}`;
        const back = pick(4) === 0;
        events.push({ ...base, type: 'transfer_out', quantityMilli: -quantity, transferId });
        // Sometimes dated before its sending, as a phone with a wrong clock does.
        if (pick(5) > 0)
          events.push({
            id: `${id}-in`,
            stationId: back === (base.stationId === IKEJA) ? IKEJA : LEKKI,
            at: new Date(when.getTime() + (pick(60) - 10) * 60_000),
            type: back ? 'transfer_back' : 'transfer_in',
            quantityMilli: quantity,
            transferId,
          });
      }
    }
    const whole = stockSteps(events);
    for (let from = 0; from <= 600; from += 7) {
      const cut = minute(from).getTime();
      const earlier = whole.filter((step) => step.countsAt.getTime() < cut);
      const later = whole.filter((step) => step.countsAt.getTime() >= cut);
      const stations = new Map(earlier.map((step) => [step.event.stationId, step.after]));
      const sendings = new Map(
        earlier
          .filter((step) => step.event.type === 'transfer_out')
          .map((step) => [
            step.event.transferId!,
            { at: step.countsAt, costMillikobo: step.unitCostMillikobo },
          ]),
      );
      expect(
        stockSteps(
          later.map((step) => step.event),
          { stations, sendings },
        ),
        `seed ${SEED}, from minute ${from}`,
      ).toEqual(later);
    }
  });

  it('INV-10 a take back dated before its sending (a wrong clock) counts when it left, at the cost it left with', () => {
    const events = [
      entry({
        type: 'receipt',
        at: at('08:00'),
        quantityMilli: units(10),
        costMillikobo: perUnit(100),
      }),
      entry({ type: 'transfer_out', at: at('09:00'), quantityMilli: -units(4), transferId: 't9' }),
      entry({ type: 'transfer_back', at: at('08:55'), quantityMilli: units(4), transferId: 't9' }),
    ];
    expect(stockAt(events, IKEJA, at('08:59'))).toBe(units(10));
    expect(positionAt(events, IKEJA)).toEqual({
      onHandMilli: units(10),
      averageMillikobo: perUnit(100),
    });
  });
});

describe('slow movers (RPT-08)', () => {
  const now = new Date('2027-01-31T12:00:00Z');
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
  const slow = (onHandMilli: bigint, sold: number | null, received: number | null) =>
    isSlowMover(
      {
        onHandMilli,
        lastSaleAt: sold === null ? null : daysAgo(sold),
        lastReceivedAt: received === null ? null : daysAgo(received),
      },
      now,
    );

  it('RPT-08 an item with stock and no sale in 30 days is slow; one never sold too', () => {
    expect(slow(5000n, 30, 60)).toBe(true);
    expect(slow(5000n, 29.9, 60)).toBe(false);
    expect(slow(5000n, null, 60)).toBe(true);
  });

  it('RPT-08 an item received less than 30 days ago is not slow, nor one with no stock', () => {
    expect(slow(5000n, null, 29.9)).toBe(false);
    expect(slow(5000n, 45, 30)).toBe(true);
    expect(slow(0n, 45, 60)).toBe(false);
    expect(slow(-1000n, 45, 60)).toBe(false);
  });
});
