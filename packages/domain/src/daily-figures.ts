// RPT-13 (P1.7): the figures of one station and trading day, and how days and stations are added together. Home,
// the dashboard, the daily sales report, the payment mix, their exports and the daily summary all read these, so
// nothing is added up a second way. What is read from the database is in apps/api/src/reports/daily-figures.ts.

import { cashToLodge, type CashToLodge } from './cash-to-lodge.js';
import {
  dayTotals,
  rungUp,
  type DayTotals,
  type OverviewShiftStatus,
  type RungUp,
  type ShiftFigures,
} from './overview.js';
import { dayCardCheck, onDayTerminals, type CardCheck, type TerminalTotal } from './shifts.js';

/** BR-SHF-06, POS-05: how a sale was paid. TODO(PRD-GAP): account sales join with customer accounts (P2.6). */
export const DAY_METHODS = ['cash', 'card', 'transfer'] as const;
export type DayMethod = (typeof DAY_METHODS)[number];

/** Kobo by how it was paid. */
export type ByMethod = Record<DayMethod, bigint>;
export const noneByMethod = (): ByMethod => ({ cash: 0n, card: 0n, transfer: 0n });

/** Sales entered one by one at a nozzle and paid one way, voided ones left out. */
export interface RecordedSales {
  method: string;
  soldMilli: bigint;
  valueKobo: bigint;
}

export interface DayNozzle {
  nozzleId: string;
  productId: string;
  /** BR-SHF-02, BR-SHF-04: by the meters of the closing that counts; 0 until the shift closes. */
  soldMilli: bigint;
  valueKobo: bigint;
  /** SHF-08: pumped for a test and poured back, in no sales figure. */
  testedMilli: bigint;
  /** SHF-03: what was entered sale by sale; empty for a shift recorded as totals. */
  recorded: readonly RecordedSales[];
}

export interface DayCount {
  declaredCashKobo: bigint;
  /** EXP1-03: the latest count's difference, after the expenses decided since. */
  varianceKobo: bigint;
}

/** One shift of the day, by its latest closing and its latest count. */
export interface DayShift {
  status: OverviewShiftStatus;
  mode: string;
  nozzles: readonly DayNozzle[];
  /** Null while the shift is open. Its card and transfer sales are of fuel only. */
  count: (DayCount & { cardKobo: bigint; transferKobo: bigint }) | null;
  /** POS-12: card sales of its forecourt tills, which went through the same terminals. */
  shopCardKobo: bigint;
  /** SHF-13: its own terminals' standing totals. */
  terminals: readonly TerminalTotal[];
  /** EXP1-03: approved expenses paid from its cash. */
  cashExpensesKobo: bigint;
}

/** One till of the day: a mart till, or a shift's forecourt till (POS-12), which belongs to its shift's day. */
export interface DayTill {
  status: string;
  insideShift: boolean;
  /** What customers paid, voided sales left out. */
  paid: ByMethod;
  /** POS-09: what this till gave back. */
  refunded: ByMethod;
  categories: readonly { categoryId: string | null; salesKobo: bigint; returnsKobo: bigint }[];
  count: (DayCount & { openingFloatKobo: bigint }) | null;
  /** EXP1-03: approved expenses paid from its cash; a forecourt till's are its shift's. */
  cashExpensesKobo: bigint;
}

export interface StatusAmount {
  kobo: bigint;
  count: number;
}

/** EXP1-05: the day's expenses by status; withdrawn and reversed ones are in no figure. */
export interface DayExpenses {
  approved: StatusAmount;
  pending: StatusAmount;
  rejected: StatusAmount;
}

/** Litres and value by the meters, and the part of them entered sale by sale, by how it was paid. */
export interface FuelSales {
  soldMilli: bigint;
  valueKobo: bigint;
  testedMilli: bigint;
  /** Null when no sale was entered one by one: then how it was paid is not recorded here, which is not 0. */
  byMethod: Record<DayMethod, { soldMilli: bigint; valueKobo: bigint }> | null;
  /**
   * What the meters counted beyond the sales entered one by one: a shift recorded as totals, or sales nobody
   * entered. Below zero when more was entered than the meters counted. byMethod and this add up to the whole.
   */
  notSplit: { soldMilli: bigint; valueKobo: bigint };
}

export interface ShopFigures {
  /** What customers paid at the mart tills and the forecourt tills, VAT included. */
  salesKobo: bigint;
  /** POS-09: given back from these tills. */
  returnsKobo: bigint;
  /** salesKobo − returnsKobo. */
  netKobo: bigint;
  /** By how it was paid, what was given back taken off. */
  paid: ByMethod;
  categories: {
    categoryId: string | null;
    salesKobo: bigint;
    returnsKobo: bigint;
    netKobo: bigint;
  }[];
  /** BR-MRT-04: the mart tills' differences; a forecourt till's is in its shift's. */
  cashDifferenceKobo: bigint;
  countedTills: number;
  openTills: number;
  waitingTills: number;
  /** Tills of the day, forecourt tills too. */
  tills: number;
}

/** SHF-13, BR-SHF-09: the day's card difference. */
export interface CardFigures {
  /** Null until a terminal's total is entered: not recorded, never 0. */
  differenceKobo: bigint | null;
  /** Card sales that were checked against a terminal's total. */
  checkedKobo: bigint;
  /** Card sales no terminal total checks yet. */
  uncheckedKobo: bigint;
}

export interface DayFigures {
  /** Every shift of the day, also one that only opened. */
  shifts: number;
  reopenedShifts: number;
  /** Fuel by the shifts: sales, products, cash difference, how customers paid, open and waiting shifts. */
  fuel: DayTotals;
  products: ({ productId: string } & FuelSales)[];
  nozzles: ({ nozzleId: string; productId: string } & FuelSales)[];
  shop: ShopFigures;
  card: CardFigures;
  expenses: DayExpenses;
  lodge: CashToLodge;
}

export interface StationDay {
  shifts: readonly DayShift[];
  tills: readonly DayTill[];
  /** SHF-13: the standing totals of the terminals that served the whole station that day. */
  dayTerminals: readonly TerminalTotal[];
  expenses: DayExpenses;
}

const sum = (values: readonly bigint[]) => values.reduce((total, value) => total + value, 0n);

/** RPT-01: what an open shift has rung up so far; null when it is recorded as totals, which report at close. */
export function shiftRungUp(shift: Pick<DayShift, 'mode' | 'nozzles'>): RungUp | null {
  if (shift.mode === 'totals') return null;
  return rungUp(
    shift.nozzles.flatMap(({ nozzleId, productId, recorded }) =>
      recorded.map((sales) => ({
        nozzleId,
        productId,
        quantityMilli: sales.soldMilli,
        amountKobo: sales.valueKobo,
        method: sales.method,
      })),
    ),
  );
}

/** What a shift adds to the day: by the meters once it closed, what it has rung up so far while it is open. */
export function shiftFuel(shift: DayShift): ShiftFigures {
  if (shift.status !== 'open')
    return {
      status: shift.status,
      salesKobo: sum(shift.nozzles.map((nozzle) => nozzle.valueKobo)),
      varianceKobo: shift.count?.varianceKobo ?? null,
      cardKobo: shift.count?.cardKobo ?? 0n,
      transferKobo: shift.count?.transferKobo ?? 0n,
      fuels: shift.nozzles,
    };
  const so = shiftRungUp(shift);
  return {
    status: 'open',
    salesKobo: so?.salesKobo ?? null,
    varianceKobo: null,
    cardKobo: so?.cardKobo ?? 0n,
    transferKobo: so?.transferKobo ?? 0n,
    fuels: so?.byProduct ?? [],
  };
}

const isMethod = (method: string): method is DayMethod =>
  (DAY_METHODS as readonly string[]).includes(method);

function nozzleSales(shift: DayShift, nozzle: DayNozzle): FuelSales {
  const entered = {
    soldMilli: sum(nozzle.recorded.map((sales) => sales.soldMilli)),
    valueKobo: sum(nozzle.recorded.map((sales) => sales.valueKobo)),
  };
  // An open shift's meters are not read yet: what it has rung up is all there is.
  const whole = shift.status === 'open' ? entered : nozzle;
  let byMethod: FuelSales['byMethod'] = null;
  for (const sales of nozzle.recorded) {
    if (!isMethod(sales.method)) continue;
    byMethod ??= noSplit();
    byMethod[sales.method].soldMilli += sales.soldMilli;
    byMethod[sales.method].valueKobo += sales.valueKobo;
  }
  const split = byMethod ? DAY_METHODS.map((method) => byMethod[method]) : [];
  return {
    soldMilli: whole.soldMilli,
    valueKobo: whole.valueKobo,
    testedMilli: nozzle.testedMilli,
    byMethod,
    notSplit: {
      soldMilli: whole.soldMilli - sum(split.map((part) => part.soldMilli)),
      valueKobo: whole.valueKobo - sum(split.map((part) => part.valueKobo)),
    },
  };
}

const noSplit = (): NonNullable<FuelSales['byMethod']> => ({
  cash: { soldMilli: 0n, valueKobo: 0n },
  card: { soldMilli: 0n, valueKobo: 0n },
  transfer: { soldMilli: 0n, valueKobo: 0n },
});

/** Adds lines of the same key together, in the order each key first appears. */
function grouped<T>(
  lines: readonly T[],
  keyOf: (line: T) => string | null,
  add: (a: T, b: T) => T,
): T[] {
  const found = new Map<string | null, T>();
  for (const line of lines) {
    const key = keyOf(line);
    const held = found.get(key);
    found.set(key, held === undefined ? line : add(held, line));
  }
  return [...found.values()];
}

function addFuel<T extends FuelSales>(a: T, b: FuelSales): T {
  const part = (
    x: { soldMilli: bigint; valueKobo: bigint },
    y: { soldMilli: bigint; valueKobo: bigint },
  ) => ({ soldMilli: x.soldMilli + y.soldMilli, valueKobo: x.valueKobo + y.valueKobo });
  const [one, other] = [a.byMethod, b.byMethod];
  return {
    ...a,
    ...part(a, b),
    testedMilli: a.testedMilli + b.testedMilli,
    byMethod:
      one && other
        ? {
            cash: part(one.cash, other.cash),
            card: part(one.card, other.card),
            transfer: part(one.transfer, other.transfer),
          }
        : (one ?? other),
    notSplit: part(a.notSplit, b.notSplit),
  };
}

const addMethods = (a: ByMethod, b: ByMethod): ByMethod => ({
  cash: a.cash + b.cash,
  card: a.card + b.card,
  transfer: a.transfer + b.transfer,
});

/**
 * BR-SHF-09 (ADR 0007 item 9): the day's card difference. The day's terminal totals check the card sales of the
 * shifts on those terminals; a shift with terminals all of its own is checked by its own totals. No card sale
 * and no terminal is counted twice. TODO(PRD-GAP): a mart till's card sales are checked against no terminal,
 * as on Shift reports; they are in no figure here.
 */
export function dayCardFigures(
  dayTerminals: readonly TerminalTotal[],
  shifts: readonly { cardKobo: bigint; terminals: readonly TerminalTotal[] }[],
): CardFigures & { day: CardCheck } {
  const day = dayCardCheck(dayTerminals, shifts);
  let differenceKobo = day.differenceKobo;
  let checkedKobo = day.differenceKobo === null ? 0n : day.cardSalesKobo;
  for (const shift of shifts) {
    if (shift.terminals.length === 0) continue;
    if (dayTerminals.length > 0 && onDayTerminals(dayTerminals, shift.terminals)) continue;
    const own = sum(shift.terminals.map(({ totalKobo }) => totalKobo)) - shift.cardKobo;
    differenceKobo = (differenceKobo ?? 0n) + own;
    checkedKobo += shift.cardKobo;
  }
  const all = sum(shifts.map(({ cardKobo }) => cardKobo));
  return { differenceKobo, checkedKobo, uncheckedKobo: all - checkedKobo, day };
}

/** What a closed shift put through the card terminals: its fuel and its forecourt tills' sales. */
export const shiftCardKobo = (shift: Pick<DayShift, 'count' | 'shopCardKobo'>): bigint =>
  (shift.count?.cardKobo ?? 0n) + shift.shopCardKobo;

/** RPT-13: everything one station's trading day comes to. */
export function stationDayFigures(day: StationDay): DayFigures {
  const nozzles = day.shifts.flatMap((shift) =>
    shift.nozzles.map((nozzle) => ({
      nozzleId: nozzle.nozzleId,
      productId: nozzle.productId,
      ...nozzleSales(shift, nozzle),
    })),
  );
  const { differenceKobo, checkedKobo, uncheckedKobo } = dayCardFigures(
    day.dayTerminals,
    day.shifts
      .filter((shift) => shift.status !== 'open')
      .map((shift) => ({ cardKobo: shiftCardKobo(shift), terminals: shift.terminals })),
  );
  const marts = day.tills.filter((till) => !till.insideShift);
  return {
    shifts: day.shifts.length,
    reopenedShifts: day.shifts.filter((shift) => shift.status === 'reopened').length,
    fuel: dayTotals(day.shifts.map(shiftFuel)),
    products: grouped(nozzles, (line) => line.productId, addFuel).map(({ nozzleId, ...line }) => {
      void nozzleId;
      return line;
    }),
    // A nozzle moved to another product in the day has a line for each.
    nozzles: grouped(nozzles, (line) => `${line.nozzleId} ${line.productId}`, addFuel),
    shop: shopFigures(day.tills),
    card: { differenceKobo, checkedKobo, uncheckedKobo },
    expenses: day.expenses,
    lodge: cashToLodge(
      [
        ...day.shifts.flatMap(({ count }) => (count ? [count] : [])),
        ...marts.flatMap(({ count }) => (count ? [count] : [])),
      ],
      // Only what came out of a counted drawer: an open one's cash is in no line yet.
      [...day.shifts, ...marts].map((each) => (each.count ? each.cashExpensesKobo : 0n)),
    ),
  };
}

function shopFigures(tills: readonly DayTill[]): ShopFigures {
  const totalOf = (amounts: ByMethod) => amounts.cash + amounts.card + amounts.transfer;
  const marts = tills.filter((till) => !till.insideShift);
  const counted = marts.flatMap(({ count }) => (count ? [count] : []));
  const salesKobo = sum(tills.map((till) => totalOf(till.paid)));
  const returnsKobo = sum(tills.map((till) => totalOf(till.refunded)));
  return {
    salesKobo,
    returnsKobo,
    netKobo: salesKobo - returnsKobo,
    paid: tills.reduce(
      (all, { paid, refunded }) => ({
        cash: all.cash + paid.cash - refunded.cash,
        card: all.card + paid.card - refunded.card,
        transfer: all.transfer + paid.transfer - refunded.transfer,
      }),
      noneByMethod(),
    ),
    categories: grouped(
      tills.flatMap((till) =>
        till.categories.map((each) => ({ ...each, netKobo: each.salesKobo - each.returnsKobo })),
      ),
      (line) => line.categoryId,
      addCategory,
    ),
    cashDifferenceKobo: sum(counted.map((count) => count.varianceKobo)),
    countedTills: counted.length,
    openTills: marts.filter((till) => till.status === 'open').length,
    waitingTills: marts.filter((till) => till.status === 'pending_approval').length,
    tills: tills.length,
  };
}

type Category = ShopFigures['categories'][number];
const addCategory = (a: Category, b: Category): Category => ({
  categoryId: a.categoryId,
  salesKobo: a.salesKobo + b.salesKobo,
  returnsKobo: a.returnsKobo + b.returnsKobo,
  netKobo: a.netKobo + b.netKobo,
});

export const noExpenses = (): DayExpenses => ({
  approved: { kobo: 0n, count: 0 },
  pending: { kobo: 0n, count: 0 },
  rejected: { kobo: 0n, count: 0 },
});

const EMPTY: StationDay = { shifts: [], tills: [], dayTerminals: [], expenses: noExpenses() };

/** RPT-13: several station days together: a company's day, a station's month. */
export function addDayFigures(days: readonly DayFigures[]): DayFigures {
  return days.reduce(addTwo, stationDayFigures(EMPTY));
}

function addTwo(a: DayFigures, b: DayFigures): DayFigures {
  const amount = (x: StatusAmount, y: StatusAmount) => ({
    kobo: x.kobo + y.kobo,
    count: x.count + y.count,
  });
  return {
    shifts: a.shifts + b.shifts,
    reopenedShifts: a.reopenedShifts + b.reopenedShifts,
    fuel: {
      salesKobo: a.fuel.salesKobo + b.fuel.salesKobo,
      fuels: grouped(
        [...a.fuel.fuels, ...b.fuel.fuels],
        (line) => line.productId,
        (x, y) => ({
          productId: x.productId,
          soldMilli: x.soldMilli + y.soldMilli,
          valueKobo: x.valueKobo + y.valueKobo,
        }),
      ),
      cashDifferenceKobo: a.fuel.cashDifferenceKobo + b.fuel.cashDifferenceKobo,
      countedShifts: a.fuel.countedShifts + b.fuel.countedShifts,
      waitingShifts: a.fuel.waitingShifts + b.fuel.waitingShifts,
      openShifts: a.fuel.openShifts + b.fuel.openShifts,
      reportAtClose: a.fuel.reportAtClose + b.fuel.reportAtClose,
      paid: {
        cashKobo: a.fuel.paid.cashKobo + b.fuel.paid.cashKobo,
        cardKobo: a.fuel.paid.cardKobo + b.fuel.paid.cardKobo,
        transferKobo: a.fuel.paid.transferKobo + b.fuel.paid.transferKobo,
      },
    },
    products: grouped([...a.products, ...b.products], (line) => line.productId, addFuel),
    nozzles: grouped(
      [...a.nozzles, ...b.nozzles],
      (line) => `${line.nozzleId} ${line.productId}`,
      addFuel,
    ),
    shop: {
      salesKobo: a.shop.salesKobo + b.shop.salesKobo,
      returnsKobo: a.shop.returnsKobo + b.shop.returnsKobo,
      netKobo: a.shop.netKobo + b.shop.netKobo,
      paid: addMethods(a.shop.paid, b.shop.paid),
      categories: grouped(
        [...a.shop.categories, ...b.shop.categories],
        (line) => line.categoryId,
        addCategory,
      ),
      cashDifferenceKobo: a.shop.cashDifferenceKobo + b.shop.cashDifferenceKobo,
      countedTills: a.shop.countedTills + b.shop.countedTills,
      openTills: a.shop.openTills + b.shop.openTills,
      waitingTills: a.shop.waitingTills + b.shop.waitingTills,
      tills: a.shop.tills + b.shop.tills,
    },
    card: {
      differenceKobo:
        a.card.differenceKobo === null && b.card.differenceKobo === null
          ? null
          : (a.card.differenceKobo ?? 0n) + (b.card.differenceKobo ?? 0n),
      checkedKobo: a.card.checkedKobo + b.card.checkedKobo,
      uncheckedKobo: a.card.uncheckedKobo + b.card.uncheckedKobo,
    },
    expenses: {
      approved: amount(a.expenses.approved, b.expenses.approved),
      pending: amount(a.expenses.pending, b.expenses.pending),
      rejected: amount(a.expenses.rejected, b.expenses.rejected),
    },
    lodge: {
      declaredKobo: a.lodge.declaredKobo + b.lodge.declaredKobo,
      cashExpensesPaidKobo: a.lodge.cashExpensesPaidKobo + b.lodge.cashExpensesPaidKobo,
      counted: a.lodge.counted + b.lodge.counted,
      toLodgeKobo: a.lodge.toLodgeKobo + b.lodge.toLodgeKobo,
    },
  };
}

/** RPT-07: how the day's customers paid, fuel and shop together, what the shop gave back taken off. */
export function dayPaid(figures: Pick<DayFigures, 'fuel' | 'shop'>): ByMethod {
  const { paid } = figures.fuel;
  return addMethods(
    { cash: paid.cashKobo, card: paid.cardKobo, transfer: paid.transferKobo },
    figures.shop.paid,
  );
}

/** RPT-13: whether any shift gave fuel figures. Without one, fuel sales are "Not recorded", never ₦0.00. */
export function fuelRecorded(figures: Pick<DayFigures, 'shifts' | 'fuel'>): boolean {
  return figures.shifts - figures.fuel.reportAtClose > 0;
}

/** RPT-13: whether any till was opened. Without one, shop sales are "Not recorded", never ₦0.00. */
export function shopRecorded(figures: Pick<DayFigures, 'shop'>): boolean {
  return figures.shop.tills > 0;
}

/** RPT-13: whether any expense was entered, whatever was decided on it. */
export function expensesRecorded({ expenses }: Pick<DayFigures, 'expenses'>): boolean {
  return expenses.approved.count + expenses.pending.count + expenses.rejected.count > 0;
}

/** RPT-13: whether the day has any figure: a shift that counts, or a till. Without one it is "Not recorded". */
export function hasFigures(figures: DayFigures): boolean {
  return fuelRecorded(figures) || shopRecorded(figures);
}

/** RPT-03: what still keeps a day from being final, in words; empty when every shift and till is closed. */
export function notFinalParts(figures: DayFigures): string[] {
  const { openShifts, waitingShifts } = figures.fuel;
  const { openTills, waitingTills } = figures.shop;
  const parts: string[] = [];
  const say = (shifts: number, tills: number, what: string) => {
    const each = [
      shifts > 0 ? `${shifts} shift${shifts === 1 ? '' : 's'}` : null,
      tills > 0 ? `${tills} till${tills === 1 ? '' : 's'}` : null,
    ].filter(Boolean);
    if (each.length > 0) parts.push(`${each.join(' and ')} ${what}`);
  };
  say(openShifts, openTills, 'open');
  say(waitingShifts, waitingTills, 'waiting for approval');
  say(figures.reopenedShifts, 0, 'reopened for a correction');
  return parts;
}

/** WET-07: a tank's loss or gain on a day, as far as it is known. */
export interface TankVariance {
  unit: string;
  varianceMilli: bigint | null;
}

/** RPT-01: the tanks' loss or gain together, litres only; null while no tank has both its dips. */
export function wetStockTotal(tanks: readonly TankVariance[]): {
  varianceMilli: bigint | null;
  /** Tanks kept in litres whose dips are not both there. */
  missing: number;
  /** Tanks in another unit (LPG per kg), never added to litres. */
  otherUnits: { unit: string; varianceMilli: bigint }[];
} {
  const known = (tank: TankVariance) => tank.varianceMilli !== null;
  const litres = tanks.filter((tank) => tank.unit === 'litre');
  const counted = litres.filter(known);
  return {
    varianceMilli:
      counted.length === 0 ? null : sum(counted.map((tank) => tank.varianceMilli ?? 0n)),
    missing: litres.length - counted.length,
    otherUnits: grouped(
      tanks
        .filter((tank) => tank.unit !== 'litre' && known(tank))
        .map((tank) => ({ unit: tank.unit, varianceMilli: tank.varianceMilli! })),
      (line) => line.unit,
      (a, b) => ({ unit: a.unit, varianceMilli: a.varianceMilli + b.varianceMilli }),
    ),
  };
}
