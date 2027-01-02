import { describe, expect, it } from 'vitest';
import { cashToLodge } from './cash-to-lodge.js';
import { dayCards } from './shifts.js';
import {
  addDayFigures,
  dayPaid,
  hasFigures,
  noExpenses,
  noneByMethod,
  notFinalParts,
  stationDayFigures,
  wetStockTotal,
  type DayShift,
  type DayTill,
  type StationDay,
} from './daily-figures.js';

const naira = (amount: number) => BigInt(amount) * 100n;
const at = new Date('2027-01-01T18:00:00Z');
const terminal = (label: string, totalKobo: bigint) => ({ label, totalKobo, enteredAt: at });

/** 100 l of petrol at ₦950, of which 60 l were entered as cash and 30 l by card. */
const shift = (more: Partial<DayShift> = {}): DayShift => ({
  status: 'closed',
  mode: 'per_transaction',
  nozzles: [
    {
      nozzleId: 'n1',
      productId: 'pms',
      soldMilli: 100_000n,
      valueKobo: naira(95_000),
      testedMilli: 20_000n,
      recorded: [
        { method: 'cash', soldMilli: 60_000n, valueKobo: naira(57_000) },
        { method: 'card', soldMilli: 30_000n, valueKobo: naira(28_500) },
      ],
    },
  ],
  count: {
    declaredCashKobo: naira(60_000),
    varianceKobo: -naira(1_500),
    cardKobo: naira(28_500),
    transferKobo: 0n,
  },
  shopCardKobo: 0n,
  terminals: [],
  cashExpensesKobo: naira(5_000),
  ...more,
});
const till = (more: Partial<DayTill> = {}): DayTill => ({
  status: 'closed',
  insideShift: false,
  paid: { cash: naira(10_000), card: naira(2_000), transfer: 0n },
  refunded: { ...noneByMethod(), cash: naira(1_000) },
  categories: [
    { categoryId: 'drinks', salesKobo: naira(12_000), returnsKobo: 0n },
    { categoryId: 'drinks', salesKobo: 0n, returnsKobo: naira(1_000) },
  ],
  count: { declaredCashKobo: naira(14_000), openingFloatKobo: naira(5_000), varianceKobo: 0n },
  cashExpensesKobo: 0n,
  terminals: [],
  ...more,
});
const day = (more: Partial<StationDay> = {}) =>
  stationDayFigures({
    shifts: [shift()],
    tills: [till()],
    dayTerminals: [],
    expenses: noExpenses(),
    ...more,
  });

describe('RPT-13 RPT-09 cash to lodge', () => {
  it('RPT-13 a shift’s cash and a mart till’s less its float; the expenses are shown and not taken off again', () => {
    expect(
      cashToLodge(
        [
          { declaredCashKobo: naira(60_000) },
          { declaredCashKobo: naira(14_000), openingFloatKobo: naira(5_000) },
        ],
        [naira(5_000), naira(500)],
      ),
    ).toEqual({
      declaredKobo: naira(69_000),
      cashExpensesPaidKobo: naira(5_500),
      counted: 2,
      toLodgeKobo: naira(69_000),
    });
  });

  it('RPT-13 POS-12 a forecourt till’s cash is inside its shift’s count, so it is not counted twice', () => {
    expect(
      cashToLodge(
        [
          { declaredCashKobo: naira(60_000) },
          { declaredCashKobo: naira(3_000), insideShift: true },
        ],
        [],
      ).toLodgeKobo,
    ).toBe(naira(60_000));
    const forecourt = till({
      insideShift: true,
      count: { declaredCashKobo: naira(3_000), openingFloatKobo: 0n, varianceKobo: 0n },
      cashExpensesKobo: naira(700),
    });
    expect(day({ tills: [forecourt] }).lodge).toEqual({
      declaredKobo: naira(60_000),
      cashExpensesPaidKobo: naira(5_000),
      counted: 1,
      toLodgeKobo: naira(60_000),
    });
  });
});

describe('RPT-13 a station’s day', () => {
  it('RPT-13 splits what was entered sale by sale, and what the meters counted beyond it is "not split"', () => {
    const [line] = day().products;
    expect(line).toEqual({
      productId: 'pms',
      soldMilli: 100_000n,
      valueKobo: naira(95_000),
      testedMilli: 20_000n,
      byMethod: {
        cash: { soldMilli: 60_000n, valueKobo: naira(57_000) },
        card: { soldMilli: 30_000n, valueKobo: naira(28_500) },
        transfer: { soldMilli: 0n, valueKobo: 0n },
      },
      notSplit: { soldMilli: 10_000n, valueKobo: naira(9_500) },
    });
  });

  it('RPT-13 a shift entered as totals has no split by payment, which is not 0', () => {
    const totals = shift({
      mode: 'totals',
      nozzles: [{ ...shift().nozzles[0]!, recorded: [] }],
    });
    expect(day({ shifts: [totals] }).nozzles[0]).toMatchObject({
      byMethod: null,
      notSplit: { soldMilli: 100_000n, valueKobo: naira(95_000) },
    });
    // Beside a shift that does record them, its part stays apart.
    expect(day({ shifts: [totals, shift()] }).nozzles[0]).toMatchObject({
      soldMilli: 200_000n,
      byMethod: { cash: { soldMilli: 60_000n } },
      notSplit: { soldMilli: 110_000n },
    });
  });

  it('RPT-13 an open shift counts what it has rung up, and an open one on totals is in no sales figure', () => {
    const open = shift({ status: 'open', count: null, cashExpensesKobo: naira(900) });
    const figures = day({ shifts: [open], tills: [] });
    expect(figures.fuel).toMatchObject({
      salesKobo: naira(85_500),
      openShifts: 1,
      countedShifts: 0,
    });
    expect(figures.products[0]).toMatchObject({
      soldMilli: 90_000n,
      notSplit: { soldMilli: 0n, valueKobo: 0n },
    });
    // Its drawer is not counted, so neither its cash nor what was paid from it is in the lodgement yet.
    expect(figures.lodge).toEqual({
      declaredKobo: 0n,
      cashExpensesPaidKobo: 0n,
      toLodgeKobo: 0n,
      counted: 0,
    });

    const totals = shift({
      status: 'open',
      mode: 'totals',
      count: null,
      nozzles: [{ ...shift().nozzles[0]!, soldMilli: 0n, valueKobo: 0n, recorded: [] }],
    });
    const alone = day({ shifts: [totals], tills: [] });
    expect(alone.fuel).toMatchObject({ salesKobo: 0n, reportAtClose: 1 });
    expect(hasFigures(alone)).toBe(false);
  });

  it('RPT-13 POS-09 shop sales less returns, by category and payment, with the fuel for how customers paid', () => {
    const figures = day();
    expect(figures.shop).toMatchObject({
      salesKobo: naira(12_000),
      returnsKobo: naira(1_000),
      netKobo: naira(11_000),
      paid: { cash: naira(9_000), card: naira(2_000), transfer: 0n },
      categories: [{ categoryId: 'drinks', netKobo: naira(11_000) }],
    });
    expect(dayPaid(figures)).toEqual({
      cash: naira(95_000 - 28_500 + 9_000),
      card: naira(30_500),
      transfer: 0n,
    });
  });

  it('RPT-13 days added together keep every figure, and a day with no card total leaves the known difference', () => {
    const checked = day({ dayTerminals: [terminal('POS 1', naira(28_000))] });
    const both = addDayFigures([day(), checked]);
    expect(both.card).toEqual({
      differenceKobo: -naira(500),
      checkedKobo: naira(28_500),
      // The unchecked day's shift, and the shop's ₦2,000 of both days, whose terminal totals were not entered.
      uncheckedKobo: naira(32_500),
    });
    expect(both.fuel.salesKobo).toBe(naira(190_000));
    expect(both.fuel.cashDifferenceKobo).toBe(-naira(3_000));
    expect(both.lodge.toLodgeKobo).toBe(naira(138_000));
    expect(both.products[0]!.notSplit.soldMilli).toBe(20_000n);
    expect(addDayFigures([])).toMatchObject({
      shifts: 0,
      card: { differenceKobo: null },
      products: [],
    });
  });

  it('RPT-03 says in words what keeps the day from being final', () => {
    const waiting = shift({ status: 'pending_approval' });
    const figures = day({
      shifts: [
        shift({ status: 'open', count: null }),
        waiting,
        waiting,
        shift({ status: 'reopened' }),
      ],
      tills: [till({ status: 'open', count: null })],
    });
    expect(notFinalParts(figures)).toEqual([
      '1 shift and 1 till open',
      '2 shifts waiting for approval',
      '1 shift reopened for a correction',
    ]);
    expect(notFinalParts(day())).toEqual([]);
  });
});

describe('BR-SHF-09 RPT-01 the day’s card difference', () => {
  const sold = (cardKobo: bigint, terminals: ReturnType<typeof terminal>[] = []) => ({
    cardKobo,
    terminals,
  });

  it('BR-SHF-09 is null until a terminal total is entered', () => {
    expect(dayCards([], [sold(naira(1_000))], [])).toMatchObject({
      differenceKobo: null,
      uncheckedKobo: naira(1_000),
    });
  });

  it('BR-SHF-09 the day’s terminals check the shifts on them; a shift on its own terminal is checked by it, once', () => {
    const figures = dayCards(
      [terminal('POS 1', naira(900))],
      [
        sold(naira(1_000)),
        sold(naira(500), [terminal('POS 2', naira(520))]),
        // Its own total of a terminal the day also has: inside the day's check.
        sold(naira(100), [terminal('pos 1', naira(100))]),
      ],
      [],
    );
    expect(figures).toMatchObject({
      differenceKobo: naira(900) - naira(1_100) + naira(20),
      checkedKobo: naira(1_600),
      uncheckedKobo: 0n,
    });
  });

  it('RPT-09 BR-SHF-09 a shop till is checked by its own terminals; not entered is not 0.00 (PRD-GAPS 112)', () => {
    const figures = dayCards(
      [terminal('POS 1', naira(1_000))],
      [sold(naira(1_000))],
      [sold(naira(300), [terminal('POS 3', naira(310))]), sold(naira(200))],
    );
    expect(figures.tills).toEqual([
      { cardSalesKobo: naira(300), differenceKobo: naira(10), alert: false, basis: 'shift' },
      { cardSalesKobo: naira(200), differenceKobo: null, alert: false, basis: null },
    ]);
    // The till without a total is not in the day's check: its sales are not checked, and make no difference.
    expect(figures).toMatchObject({
      day: { cardSalesKobo: naira(1_000), differenceKobo: 0n },
      differenceKobo: naira(10),
      checkedKobo: naira(1_300),
      uncheckedKobo: naira(200),
    });
    expect(dayCards([], [], [sold(naira(200))]).differenceKobo).toBeNull();
  });

  it('RPT-09 BR-SHF-09 a terminal shared by pumps and shop is checked once, for the day across both (PRD-GAPS 112)', () => {
    const later = { ...terminal('pos 1', naira(1_290)), enteredAt: new Date(at.getTime() + 1) };
    const shifts = [
      sold(naira(1_000), [terminal('POS 1', naira(1_000))]),
      // On a terminal of its own: no part of it.
      sold(naira(400), [terminal('POS 2', naira(390))]),
    ];
    const tills = [sold(naira(300), [later, terminal('POS 3', naira(60))]), sold(naira(50))];
    const figures = dayCards([], shifts, tills);
    // The last total of POS 1 covers the shift's ₦1,000 and the till's; the till's POS 3 comes along.
    expect(figures.day).toEqual({
      terminals: [later, terminal('POS 3', naira(60))],
      cardSalesKobo: naira(1_300),
      differenceKobo: naira(50),
      alert: false,
      basis: 'day',
    });
    // Neither shows a difference of its own.
    expect(figures.shifts.map(({ basis, differenceKobo }) => [basis, differenceKobo])).toEqual([
      ['day', null],
      ['shift', -naira(10)],
    ]);
    expect(figures.tills.map(({ basis, differenceKobo }) => [basis, differenceKobo])).toEqual([
      ['day', null],
      [null, null],
    ]);
    expect(figures).toMatchObject({
      differenceKobo: naira(40),
      checkedKobo: naira(1_700),
      uncheckedKobo: naira(50),
    });
    // The day's own total, when a manager enters one, is the one that counts.
    expect(dayCards([terminal('POS 1', naira(1_240))], shifts, tills)).toMatchObject({
      day: { differenceKobo: 0n, cardSalesKobo: naira(1_300) },
      differenceKobo: -naira(10),
    });
  });

  it('RPT-09 no kobo of card sales is counted twice or lost, whoever used which terminal', () => {
    let seed = 7;
    const pick = (below: number) =>
      (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) % below;
    for (let round = 0; round < 300; round++) {
      const units = () =>
        Array.from({ length: pick(4) }, () =>
          sold(
            BigInt(pick(90_000)),
            Array.from({ length: pick(3) }, (_, n) =>
              terminal(`POS ${n * 2 + pick(2)}`, BigInt(pick(90_000))),
            ),
          ),
        );
      const [shifts, tills] = [units(), units()];
      const cards = dayCards(pick(3) === 0 ? [terminal('POS 1', 5_000n)] : [], shifts, tills);
      const all = [...shifts, ...tills].reduce((total, unit) => total + unit.cardKobo, 0n);
      expect(cards.checkedKobo + cards.uncheckedKobo).toBe(all);
      const parts = [cards.day, ...cards.shifts, ...cards.tills].filter(
        ({ differenceKobo }) => differenceKobo !== null,
      );
      const total = parts.reduce((sum, { differenceKobo }) => sum + differenceKobo!, 0n);
      const ownOfDay = cards.shifts.some(
        ({ basis }, n) =>
          basis === 'shift' &&
          cards.day.differenceKobo !== null &&
          shifts[n]!.terminals.some(({ label }) =>
            cards.day.terminals.some((each) => each.label === label),
          ),
      );
      // ADR 0007 item 9: only a shift whose terminal also has a day total shows its own beside the day's.
      if (!ownOfDay) expect(total).toBe(cards.differenceKobo ?? 0n);
    }
  });
});

describe('RPT-01 wet stock of a station', () => {
  it('RPT-01 adds litres only, never LPG, and is null while no tank has both its dips', () => {
    expect(
      wetStockTotal([
        { unit: 'litre', varianceMilli: -40_000n },
        { unit: 'litre', varianceMilli: 15_000n },
        { unit: 'litre', varianceMilli: null },
        { unit: 'kg', varianceMilli: -3_000n },
      ]),
    ).toEqual({
      varianceMilli: -25_000n,
      missing: 1,
      otherUnits: [{ unit: 'kg', varianceMilli: -3_000n }],
    });
    expect(wetStockTotal([{ unit: 'litre', varianceMilli: null }]).varianceMilli).toBeNull();
  });
});
