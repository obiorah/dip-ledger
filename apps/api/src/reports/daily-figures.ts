import {
  and,
  asc,
  eq,
  fuelSales,
  fuelSaleVoids,
  gte,
  inArray,
  isNull,
  lte,
  martReturnLines,
  martReturns,
  martSaleLines,
  martSalePayments,
  martSales,
  martSaleVoids,
  nozzles,
  productCategories,
  products,
  pumps,
  pumpTests,
  shiftClosings,
  shiftClosingSegments,
  shiftDeclarations,
  shiftNozzles,
  shifts,
  sql,
  terminalTotals,
  tillClosings,
  tillSessions,
  type SQL,
  type TenantTx,
} from '@dip-ledger/db';
import {
  noExpenses,
  noneByMethod,
  reportDays,
  standingTerminalTotals,
  standingTests,
  stationDayFigures,
  type ByMethod,
  type DayExpenses,
  type DayFigures,
  type DayNozzle,
  type DayShift,
  type DayTill,
  type TerminalTotal,
} from '@dip-ledger/domain';
import { anyId } from '../common/any-id.js';
import { groupBy } from '../common/group-by.js';
import { afterExpensesOf, cashExpensesOf } from '../expenses/expense-cash.js';
import { countedExpenses } from '../expenses/expense-totals.js';
import {
  reconcileStations,
  type ReconciledTank,
} from '../forecourt/wet-stock/reconciliation.service.js';
import { forecourtTakings, NO_SHOP_TAKINGS } from '../mart/forecourt-till.js';
import { tillTerminalEntries } from '../mart/till-terminals.js';

// RPT-13 (P1.7): the one place a trading day's figures are read. Home, the dashboard, the daily sales report, the
// payment mix, their exports and the daily summary call dailyFigures(); the sums are the domain's
// (daily-figures.ts). The caller checks who may see which station: this reads whatever it is asked for.
//
// A figure is worked out when it is read, from the records as they are: a late upload, a reopened shift or an
// expense approved later changes the day it belongs to, so whoever shows a day also shows when it was read.
//
// TODO(PRD-GAP): BR-NUM-04 puts every record in the day it happened in, and a shift or till that runs past the
// day's start has sales in two. Meanwhile a sale counts on its shift's or till's day, as Shift reports and Tills
// have it, so a day's sales and its counted cash are always of the same shifts and tills.

/** A shift of the day, with what a list of shifts shows beside its figures. */
export interface ReadShift extends DayShift {
  shiftId: string;
  stationId: string;
  tradingDay: string;
  attendantId: string;
  openedAt: Date;
  closedAt: Date | null;
  nozzles: (DayNozzle & { pump: string; nozzle: string })[];
}

export interface ReadTill extends DayTill {
  tillId: string;
  stationId: string;
  tradingDay: string;
  cashierName: string | null;
  shiftId: string | null;
  openedAt: Date;
}

export interface StationDayRead {
  stationId: string;
  tradingDay: string;
  figures: DayFigures;
  shifts: ReadShift[];
  tills: ReadTill[];
  dayTerminals: TerminalTotal[];
}

export type WetStockTankDay = ReconciledTank;

const between = (column: typeof shifts.tradingDay | typeof tillSessions.tradingDay, of: Period) =>
  and(gte(column, of.from), lte(column, of.to));

interface Period {
  from: string;
  to: string;
}

/**
 * RPT-13: the figures of each of these stations on each trading day from `from` to `to`, every day of every
 * station in order, also those nothing happened on. The shop's sales by category are read only when asked for, as they
 * need every line of every sale; without it `categories` is empty.
 */
export async function dailyFigures(
  tx: TenantTx,
  of: { stationIds: readonly string[]; byCategory?: boolean } & Period,
): Promise<StationDayRead[]> {
  const stationIds = [...of.stationIds];
  if (stationIds.length === 0) return [];
  const dayShifts = await readShifts(
    tx,
    and(inArray(shifts.stationId, stationIds), between(shifts.tradingDay, of))!,
  );
  const dayTills = await readTills(tx, stationIds, of, of.byCategory ?? false);
  const terminals = await tx
    .select()
    .from(terminalTotals)
    .where(
      and(
        inArray(terminalTotals.stationId, stationIds),
        gte(terminalTotals.tradingDay, of.from),
        lte(terminalTotals.tradingDay, of.to),
        isNull(terminalTotals.shiftId),
      ),
    )
    .orderBy(asc(terminalTotals.enteredAt), asc(terminalTotals.id));
  const spent = await countedExpenses(tx, { stationIds, from: of.from, to: of.to });

  const keyOf = (row: { stationId: string; tradingDay: string }) =>
    `${row.stationId} ${row.tradingDay}`;
  const shiftsBy = groupBy(dayShifts, keyOf);
  const tillsBy = groupBy(dayTills, keyOf);
  const terminalsBy = groupBy(terminals, keyOf);
  const expensesBy = new Map<string, DayExpenses>();
  for (const expense of spent) {
    const key = keyOf(expense);
    const day = expensesBy.get(key) ?? noExpenses();
    expensesBy.set(key, day);
    if (expense.status === 'withdrawn' || expense.status === 'reversed') continue;
    day[expense.status].kobo += expense.amountKobo;
    day[expense.status].count += 1;
  }
  const days = reportDays(of.from, of.to);
  return stationIds.flatMap((stationId) =>
    days.map((tradingDay): StationDayRead => {
      const key = keyOf({ stationId, tradingDay });
      const day = {
        shifts: shiftsBy.get(key) ?? [],
        tills: tillsBy.get(key) ?? [],
        dayTerminals: standingTerminalTotals(terminalsBy.get(key) ?? []),
        expenses: expensesBy.get(key) ?? noExpenses(),
      };
      return {
        stationId,
        tradingDay,
        figures: stationDayFigures(day),
        shifts: day.shifts,
        tills: day.tills,
        dayTerminals: day.dayTerminals,
      };
    }),
  );
}

/** RPT-13, WET-07: each tank's reconciliation on these days, as the Tanks page works it out, also of a tank archived since. */
export async function wetStockDays(
  tx: TenantTx,
  of: { stationIds: readonly string[] } & Period,
): Promise<Map<string, WetStockTankDay[]>> {
  return reconcileStations(tx, of.stationIds, reportDays(of.from, of.to), true);
}

/**
 * RPT-01: fuel sales entered one by one up to an instant, in the shifts of a trading day. Null when a shift of that day is
 * recorded as totals: it has no sale with a time. Only for comparing two days at the same hour; a day's sales are
 * dailyFigures'.
 */
export async function enteredSalesUntil(
  tx: TenantTx,
  of: { stationIds: readonly string[]; tradingDay: string; until: Date },
): Promise<bigint | null> {
  const inDay = and(
    inArray(shifts.stationId, [...of.stationIds]),
    eq(shifts.tradingDay, of.tradingDay),
  );
  const found = await tx.select({ id: shifts.id, mode: shifts.mode }).from(shifts).where(inDay);
  if (found.some(({ mode }) => mode === 'totals')) return null;
  const [sold] = await tx
    .select({ kobo: sql<string>`coalesce(sum(${fuelSales.amountKobo}), 0)` })
    .from(fuelSales)
    .leftJoin(fuelSaleVoids, eq(fuelSaleVoids.saleId, fuelSales.id))
    .where(
      and(
        anyId(
          fuelSales.shiftId,
          found.map(({ id }) => id),
        ),
        lte(fuelSales.soldAt, of.until),
        isNull(fuelSaleVoids.id),
      ),
    );
  return BigInt(sold!.kobo);
}

/** Shifts by the closing and the count that stand, oldest first. */
export async function readShifts(tx: TenantTx, where: SQL): Promise<ReadShift[]> {
  const found = await tx
    .select({
      id: shifts.id,
      stationId: shifts.stationId,
      tradingDay: shifts.tradingDay,
      attendantId: shifts.attendantId,
      mode: shifts.mode,
      status: shifts.status,
      openedAt: shifts.openedAt,
    })
    .from(shifts)
    .where(where)
    .orderBy(asc(shifts.openedAt), asc(shifts.id));
  if (found.length === 0) return [];
  const ids = found.map(({ id }) => id);
  const closed = found.filter(({ status }) => status !== 'open').map(({ id }) => id);
  const open = found.filter(({ status }) => status === 'open').map(({ id }) => id);

  const held = await tx
    .select({
      shiftId: shiftNozzles.shiftId,
      nozzleId: shiftNozzles.nozzleId,
      productId: shiftNozzles.productId,
      nozzle: nozzles.name,
      pump: pumps.name,
    })
    .from(shiftNozzles)
    .innerJoin(nozzles, eq(nozzles.id, shiftNozzles.nozzleId))
    .innerJoin(pumps, eq(pumps.id, nozzles.pumpId))
    .where(anyId(shiftNozzles.shiftId, ids))
    .orderBy(asc(pumps.name), asc(nozzles.name));
  // SHF-17: the highest version of a closing is the one that counts.
  const closings = new Map(
    closed.length === 0
      ? []
      : (
          await tx
            .select({
              id: shiftClosings.id,
              shiftId: shiftClosings.shiftId,
              closedAt: shiftClosings.closedAt,
            })
            .from(shiftClosings)
            .where(inArray(shiftClosings.shiftId, closed))
            .orderBy(asc(shiftClosings.version))
        ).map((row) => [row.shiftId, row]),
  );
  const closingIds = [...closings.values()].map(({ id }) => id);
  const sold =
    closingIds.length === 0
      ? []
      : await tx
          .select({
            shiftId: shiftClosingSegments.shiftId,
            nozzleId: shiftClosingSegments.nozzleId,
            soldMilli: sql<string>`sum(${shiftClosingSegments.soldMilli})`,
            valueKobo: sql<string>`sum(${shiftClosingSegments.valueKobo})`,
            testedMilli: sql<string>`sum(${shiftClosingSegments.returnedMilli})`,
          })
          .from(shiftClosingSegments)
          .where(inArray(shiftClosingSegments.closingId, closingIds))
          .groupBy(shiftClosingSegments.shiftId, shiftClosingSegments.nozzleId);
  const counts = new Map(
    closingIds.length === 0
      ? []
      : (
          await tx
            .select()
            .from(shiftDeclarations)
            .where(inArray(shiftDeclarations.closingId, closingIds))
            .orderBy(asc(shiftDeclarations.attempt))
        ).map((row) => [row.shiftId, row]),
  );
  const after = await afterExpensesOf(tx, {
    declarationIds: [...counts.values()].map(({ id }) => id),
  });
  // SHF-03: what was entered sale by sale; a voided sale is no sale.
  const entered = await tx
    .select({
      shiftId: fuelSales.shiftId,
      nozzleId: fuelSales.nozzleId,
      method: fuelSales.method,
      soldMilli: sql<string>`sum(${fuelSales.quantityMilli})`,
      valueKobo: sql<string>`sum(${fuelSales.amountKobo})`,
    })
    .from(fuelSales)
    .leftJoin(fuelSaleVoids, eq(fuelSaleVoids.saleId, fuelSales.id))
    .where(and(inArray(fuelSales.shiftId, ids), isNull(fuelSaleVoids.id)))
    .groupBy(fuelSales.shiftId, fuelSales.nozzleId, fuelSales.method);
  const tested =
    open.length === 0
      ? []
      : standingTests(
          await tx
            .select({
              id: pumpTests.id,
              reversesId: pumpTests.reversesId,
              shiftId: pumpTests.shiftId,
              nozzleId: pumpTests.nozzleId,
              returnedMilli: pumpTests.returnedMilli,
            })
            .from(pumpTests)
            .where(inArray(pumpTests.shiftId, open)),
        );
  const shop = await forecourtTakings(tx, closed);
  const spent = await cashExpensesOf(tx, { shiftIds: closed });
  const terminals =
    closed.length === 0
      ? []
      : await tx
          .select({
            shiftId: terminalTotals.shiftId,
            label: terminalTotals.label,
            totalKobo: terminalTotals.totalKobo,
            enteredAt: terminalTotals.enteredAt,
          })
          .from(terminalTotals)
          .innerJoin(shifts, eq(shifts.id, terminalTotals.shiftId))
          .where(where)
          .orderBy(asc(terminalTotals.enteredAt), asc(terminalTotals.id));

  const line = (row: { shiftId: string; nozzleId: string }) => `${row.shiftId} ${row.nozzleId}`;
  const heldBy = groupBy(held, ({ shiftId }) => shiftId);
  const soldBy = new Map(sold.map((row) => [line(row), row]));
  const enteredBy = groupBy(entered, line);
  const testedBy = groupBy(tested, line);
  const terminalsBy = groupBy(terminals, ({ shiftId }) => shiftId!);
  return found.map((shift): ReadShift => {
    const count = counts.get(shift.id);
    return {
      shiftId: shift.id,
      stationId: shift.stationId,
      tradingDay: shift.tradingDay,
      attendantId: shift.attendantId,
      mode: shift.mode,
      status: shift.status as ReadShift['status'],
      openedAt: shift.openedAt,
      closedAt: closings.get(shift.id)?.closedAt ?? null,
      nozzles: (heldBy.get(shift.id) ?? []).map((nozzle) => {
        const key = line(nozzle);
        const metered = soldBy.get(key);
        return {
          nozzleId: nozzle.nozzleId,
          productId: nozzle.productId,
          pump: nozzle.pump,
          nozzle: nozzle.nozzle,
          soldMilli: BigInt(metered?.soldMilli ?? 0),
          valueKobo: BigInt(metered?.valueKobo ?? 0),
          testedMilli: metered
            ? BigInt(metered.testedMilli)
            : (testedBy.get(key) ?? []).reduce((sum, test) => sum + test.returnedMilli, 0n),
          recorded: (enteredBy.get(key) ?? []).map((row) => ({
            method: row.method,
            soldMilli: BigInt(row.soldMilli),
            valueKobo: BigInt(row.valueKobo),
          })),
        };
      }),
      count: count
        ? {
            declaredCashKobo: count.declaredCashKobo,
            varianceKobo: BigInt(after.get(count.id)?.varianceKobo ?? count.varianceKobo),
            cardKobo: count.cardKobo,
            transferKobo: count.transferKobo,
          }
        : null,
      shopCardKobo: (shop.get(shift.id) ?? NO_SHOP_TAKINGS).cardKobo,
      terminals: standingTerminalTotals(terminalsBy.get(shift.id) ?? []),
      cashExpensesKobo: spent.get(shift.id)?.approvedKobo ?? 0n,
    };
  });
}

/** The day's tills by the count that stands, oldest first: mart tills, and the forecourt tills of its shifts. */
export async function readTills(
  tx: TenantTx,
  stationIds: string[],
  of: Period,
  byCategory: boolean,
): Promise<ReadTill[]> {
  const columns = {
    id: tillSessions.id,
    stationId: tillSessions.stationId,
    shiftId: tillSessions.shiftId,
    cashierName: tillSessions.cashierName,
    status: tillSessions.status,
    openedAt: tillSessions.openedAt,
  };
  const marts = await tx
    .select({ ...columns, tradingDay: tillSessions.tradingDay })
    .from(tillSessions)
    .where(
      and(
        inArray(tillSessions.stationId, stationIds),
        between(tillSessions.tradingDay, of),
        isNull(tillSessions.shiftId),
      ),
    );
  // POS-12: a forecourt till's cash is counted with its shift, so it is of its shift's day.
  const forecourt = await tx
    .select({ ...columns, tradingDay: shifts.tradingDay })
    .from(tillSessions)
    .innerJoin(shifts, eq(shifts.id, tillSessions.shiftId))
    .where(and(inArray(shifts.stationId, stationIds), between(shifts.tradingDay, of)));
  const found = [...marts, ...forecourt].sort(
    (a, b) => a.openedAt.getTime() - b.openedAt.getTime() || a.id.localeCompare(b.id),
  );
  if (found.length === 0) return [];
  const ids = found.map(({ id }) => id);
  const martIds = marts.map(({ id }) => id);

  const stands = and(inArray(martSales.tillSessionId, ids), isNull(martSaleVoids.id));
  const paid = await tx
    .select({
      tillId: martSales.tillSessionId,
      method: martSalePayments.method,
      kobo: sql<string>`sum(${martSalePayments.amountKobo})`,
    })
    .from(martSales)
    .innerJoin(martSalePayments, eq(martSalePayments.saleId, martSales.id))
    .leftJoin(martSaleVoids, eq(martSaleVoids.saleId, martSales.id))
    .where(stands)
    .groupBy(martSales.tillSessionId, martSalePayments.method);
  const refunded = await tx
    .select({
      tillId: martReturns.tillSessionId,
      method: martReturns.refundMethod,
      kobo: sql<string>`sum(${martReturns.refundKobo})`,
    })
    .from(martReturns)
    .where(inArray(martReturns.tillSessionId, ids))
    .groupBy(martReturns.tillSessionId, martReturns.refundMethod);
  const soldIn = !byCategory
    ? []
    : await tx
        .select({
          tillId: martSales.tillSessionId,
          categoryId: products.categoryId,
          kobo: sql<string>`sum(${martSaleLines.netKobo})`,
        })
        .from(martSales)
        .innerJoin(martSaleLines, eq(martSaleLines.saleId, martSales.id))
        .innerJoin(products, eq(products.id, martSaleLines.productId))
        .leftJoin(martSaleVoids, eq(martSaleVoids.saleId, martSales.id))
        .where(stands)
        .groupBy(martSales.tillSessionId, products.categoryId);
  // The refund's till, not the sale's: that is whose cash went down.
  const returnedIn = !byCategory
    ? []
    : await tx
        .select({
          tillId: martReturns.tillSessionId,
          categoryId: products.categoryId,
          kobo: sql<string>`sum(${martReturnLines.refundKobo})`,
        })
        .from(martReturns)
        .innerJoin(martReturnLines, eq(martReturnLines.returnId, martReturns.id))
        .innerJoin(products, eq(products.id, martReturnLines.productId))
        .where(inArray(martReturns.tillSessionId, ids))
        .groupBy(martReturns.tillSessionId, products.categoryId);
  const counts = new Map(
    martIds.length === 0
      ? []
      : (
          await tx
            .select()
            .from(tillClosings)
            .where(inArray(tillClosings.tillSessionId, martIds))
            .orderBy(asc(tillClosings.attempt))
        ).map((row) => [row.tillSessionId, row]),
  );
  const after = await afterExpensesOf(tx, {
    tillClosingIds: [...counts.values()].map(({ id }) => id),
  });
  const spent = await cashExpensesOf(tx, { tillIds: martIds });
  const terminals = await tillTerminalEntries(tx, martIds);

  const methods = (rows: { tillId: string; method: string; kobo: string }[]) => {
    const by = new Map<string, ByMethod>();
    for (const row of rows) {
      const each = by.get(row.tillId) ?? noneByMethod();
      if (row.method === 'cash' || row.method === 'card' || row.method === 'transfer')
        each[row.method] += BigInt(row.kobo);
      by.set(row.tillId, each);
    }
    return by;
  };
  const paidBy = methods(paid);
  const refundedBy = methods(refunded);
  const soldBy = groupBy(soldIn, ({ tillId }) => tillId);
  const returnedBy = groupBy(returnedIn, ({ tillId }) => tillId);
  return found.map((till): ReadTill => {
    const count = counts.get(till.id);
    return {
      tillId: till.id,
      stationId: till.stationId,
      tradingDay: till.tradingDay,
      cashierName: till.cashierName,
      shiftId: till.shiftId,
      openedAt: till.openedAt,
      status: till.status,
      insideShift: till.shiftId !== null,
      paid: paidBy.get(till.id) ?? noneByMethod(),
      refunded: refundedBy.get(till.id) ?? noneByMethod(),
      categories: [
        ...(soldBy.get(till.id) ?? []).map((row) => ({
          categoryId: row.categoryId,
          salesKobo: BigInt(row.kobo),
          returnsKobo: 0n,
        })),
        ...(returnedBy.get(till.id) ?? []).map((row) => ({
          categoryId: row.categoryId,
          salesKobo: 0n,
          returnsKobo: BigInt(row.kobo),
        })),
      ],
      count: count
        ? {
            declaredCashKobo: count.declaredCashKobo,
            openingFloatKobo: count.openingFloatKobo,
            varianceKobo: BigInt(after.get(count.id)?.varianceKobo ?? count.varianceKobo),
          }
        : null,
      cashExpensesKobo: spent.get(till.id)?.approvedKobo ?? 0n,
      terminals: standingTerminalTotals(terminals.get(till.id) ?? []),
    };
  });
}

/** The names a reader of these figures shows. */
export async function figureNames(
  tx: TenantTx,
  of: { productIds: readonly string[]; categoryIds?: readonly string[] },
) {
  const about =
    of.productIds.length === 0
      ? []
      : await tx
          .select({
            id: products.id,
            name: products.name,
            presetKey: products.presetKey,
            unit: products.unit,
          })
          .from(products)
          .where(inArray(products.id, [...new Set(of.productIds)]));
  const categories = of.categoryIds?.length
    ? await tx
        .select({ id: productCategories.id, name: productCategories.name })
        .from(productCategories)
        .where(inArray(productCategories.id, [...new Set(of.categoryIds)]))
    : [];
  return {
    products: new Map(about.map((row) => [row.id, row])),
    categories: new Map(categories.map((row) => [row.id, row.name])),
  };
}
