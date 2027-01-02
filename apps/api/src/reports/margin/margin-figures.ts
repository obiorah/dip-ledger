import {
  and,
  eq,
  gte,
  inArray,
  lt,
  lte,
  ne,
  products,
  shiftClosings,
  shiftClosingSegments,
  shiftNozzles,
  shifts,
  sql,
  tankTransferArrivals,
  tankTransfers,
  tenants,
  tradingDays,
  tillSessions,
  type TenantTx,
} from '@dip-ledger/db';
import {
  DEFAULT_TRADING_DAY_START,
  fuelSteps,
  reportDays,
  soldFuelCost,
  stockValueKobo,
  tradingDayBounds,
  tradingDayOf,
  type MarginSales,
  type StockStep,
  type DayStart,
} from '@dip-ledger/domain';
import { fuelMoves, type FuelMoveRow } from '../../forecourt/wet-stock/fuel-costs.js';
import { reconcile } from '../../forecourt/wet-stock/reconciliation.service.js';
import { freshen } from '../../mart/stock-positions.js';

// RPT-05, EXP1-05 (P1.7, ADR 0024): what a station sold, what it cost and what was lost, read from the ledgers.
// The caller checks who may see costs: this reads whatever it is asked for.
//
// A sale counts on its shift's or till's trading day, as in the daily figures (RPT-13), at the average cost at
// the moment it was made. Everything else counts on the day it happened.

export interface Period {
  from: string;
  to: string;
}

/** One product's sales at a station: what was sold less what came back, and its cost (BR-MRT-01, BR-WET-06). */
export interface ProductSales extends MarginSales {
  productId: string;
  quantityMilli: bigint;
}

/** What else moved a shop item's stock in the period, at cost. `value` is signed: below zero left the stock. */
export interface ItemStock {
  productId: string;
  /** Receipts and opening counts. */
  receivedKobo: bigint;
  /** Transfers in, and transfers taken back by the sender. */
  transferredInKobo: bigint;
  transferredOutKobo: bigint;
  /** Goods written off, above zero; damaged goods a customer brought back are in it at their sale's cost. */
  writeOffsKobo: bigint;
  countDifferencesKobo: bigint;
  /**
   * Stock whose value changed without moving: sold below zero before a dearer or cheaper receipt, a return that
   * came back at another average than it was sold at, the kobo rounding leaves.
   */
  correctionsKobo: bigint;
  /** Stock that had no cost and got one: no gain, so in no profit figure. */
  firstPricedKobo: bigint;
}

export interface ShopFigures {
  sales: ProductSales[];
  stock: ItemStock[];
  /** Entries of a loss whose cost is missing: in no figure. */
  uncostedLosses: number;
  openTills: number;
  /** What is null in a report when it is false, as a sum of nothing is not ₦0. */
  recorded: {
    /** A till of the period. */
    sales: boolean;
    /** Goods written off, or brought back damaged, at a known cost. */
    writeOffs: boolean;
    /** A count posted in the period, also one that found no difference; not when no cost is known. */
    counts: boolean;
    /** Anything that moved the shop's stock. */
    moves: boolean;
  };
}

export interface FuelFigures {
  sales: ProductSales[];
  /**
   * The tanks' loss or gain on the days whose dips and shifts are all in, at the average at the day's end. Null
   * without such a day, or when no cost is known.
   */
  differenceKobo: bigint | null;
  /** Tank days with no final reconciliation: in no figure. */
  tankDaysOut: number;
  /** Loss or gain of a fuel with no cost: in no figure. */
  uncostedLosses: number;
  /** Null when nothing sent arrived in the period, or its cost is not known. */
  lostOnTheWayKobo: bigint | null;
  /** Shifts of the period that closed. */
  closedShifts: number;
  openShifts: number;
  /** WET-11: deliveries up to the period's end with no cost yet, by product: costed at the last known average. */
  deliveriesWithoutCost: { productId: string; count: number; since: string }[];
  /** WET-13: fuel that arrived up to the period's end from a station that had no cost for it. */
  arrivalsWithoutCost: { productId: string; count: number }[];
}

export const TENANT = sql`nullif(current_setting('app.tenant_id', true), '')::uuid`;
const big = (value: string | null) => BigInt(value ?? 0);

/** The moments the period covers, by the tenant's trading day. */
export async function periodMoments(
  tx: TenantTx,
  { from, to }: Period,
): Promise<{ dayStart: DayStart; from: Date; to: Date }> {
  const [tenant] = await tx.select({ dayStart: tradingDays }).from(tenants);
  const dayStart = tenant?.dayStart ?? DEFAULT_TRADING_DAY_START;
  return {
    dayStart,
    from: tradingDayBounds(from, dayStart).from,
    to: tradingDayBounds(to, dayStart).to,
  };
}

/** The ids of the period's tills: a mart till by its own day, a forecourt till by its shift's (POS-12). */
export function periodTills(stationId: string, period: Period) {
  return sql`
    SELECT t.id FROM till_sessions t LEFT JOIN shifts s ON s.id = t.shift_id
     WHERE t.tenant_id = ${TENANT} AND t.station_id = ${stationId}
       AND coalesce(s.trading_day, t.trading_day) BETWEEN ${period.from}::date AND ${period.to}::date`;
}

/**
 * RPT-05: a station's shop sales by item and what they cost. `value_kobo` of a sale's entry is the cost at its
 * own moment (ADR 0023), so a receipt that arrives late has already corrected it. A return takes its sale's
 * cost back, whatever the average is by then. A voided sale is no sale.
 */
export async function shopFigures(
  tx: TenantTx,
  stationId: string,
  period: Period,
): Promise<ShopFigures> {
  await freshen(tx, stationId);
  const moments = await periodMoments(tx, period);
  const tills = periodTills(stationId, period);
  interface Row extends Record<string, unknown> {
    product_id: string;
    kind: string;
    costed: boolean;
    quantity: string | null;
    sales: string | null;
    value: string | null;
    cost: string | null;
    entries: string;
  }
  const { rows: sold } = await tx.execute<Row>(sql`
    WITH tills AS (${tills}),
    sold AS (
      SELECT l.id, l.product_id, l.base_quantity_milli, l.net_kobo - l.vat_kobo AS sales_kobo,
             e.value_kobo, v.id IS NOT NULL AS voided
        FROM mart_sales s
        JOIN tills ON tills.id = s.till_session_id
        JOIN mart_sale_lines l ON l.tenant_id = s.tenant_id AND l.sale_id = s.id
        LEFT JOIN mart_sale_voids v ON v.sale_id = s.id
        LEFT JOIN stock_ledger g ON g.tenant_id = l.tenant_id AND g.entry_type = 'sale' AND g.source_id = l.id
        LEFT JOIN stock_entry_positions e ON e.entry_id = g.id
       WHERE s.tenant_id = ${TENANT})
    SELECT product_id, 'sale' AS kind, value_kobo IS NOT NULL AS costed,
           sum(base_quantity_milli)::text AS quantity, sum(sales_kobo)::text AS sales,
           NULL::text AS value, (-sum(value_kobo))::text AS cost, count(*)::text AS entries
      FROM sold WHERE NOT voided GROUP BY product_id, value_kobo IS NOT NULL
    UNION ALL
    -- A voided sale left and came back, each at the average then: what is between them is a correction.
    SELECT s.product_id, 'void', s.value_kobo IS NOT NULL AND e.value_kobo IS NOT NULL,
           NULL, NULL, sum(coalesce(s.value_kobo, 0) + coalesce(e.value_kobo, 0))::text, NULL, count(*)::text
      FROM sold s
      JOIN stock_ledger g ON g.tenant_id = ${TENANT} AND g.entry_type = 'sale_void' AND g.source_id = s.id
      JOIN stock_entry_positions e ON e.entry_id = g.id
     WHERE s.voided GROUP BY s.product_id, 3`);
  const { rows: returned } = await tx.execute<Row & { damaged: boolean }>(sql`
    WITH tills AS (${tills})
    SELECT l.product_id, l.condition = 'damaged' AS damaged, sold.unit_cost_millikobo IS NOT NULL AS costed,
           sum(l.base_quantity_milli)::text AS quantity, sum(l.refund_kobo - l.vat_kobo)::text AS sales,
           sum(back.value_kobo)::text AS value, count(*)::text AS entries,
           -- As stockValueKobo: half-up once per line.
           sum(div(l.base_quantity_milli::numeric * sold.unit_cost_millikobo + 500000, 1000000))::text AS cost
      FROM mart_returns r
      JOIN tills ON tills.id = r.till_session_id
      JOIN mart_return_lines l ON l.tenant_id = r.tenant_id AND l.return_id = r.id
      LEFT JOIN stock_ledger gs ON gs.tenant_id = l.tenant_id AND gs.entry_type = 'sale' AND gs.source_id = l.sale_line_id
      LEFT JOIN stock_entry_positions sold ON sold.entry_id = gs.id
      LEFT JOIN stock_ledger gb ON gb.tenant_id = l.tenant_id AND gb.entry_type = 'return' AND gb.source_id = l.id
      LEFT JOIN stock_entry_positions back ON back.entry_id = gb.id
     WHERE r.tenant_id = ${TENANT}
     GROUP BY l.product_id, 2, 3`);
  const { rows: moved } = await tx.execute<{
    product_id: string;
    kind: string;
    value: string | null;
    missing: string;
    known: string;
    corrected: string | null;
    first_priced: string | null;
  }>(sql`
    SELECT e.product_id, g.entry_type AS kind, sum(e.value_kobo)::text AS value,
           count(*) FILTER (WHERE e.happened AND e.value_kobo IS NULL)::text AS missing,
           count(*) FILTER (WHERE e.happened AND e.value_kobo IS NOT NULL)::text AS known,
           sum(e.revalued_kobo) FILTER (WHERE NOT x.first_price)::text AS corrected,
           sum(e.revalued_kobo) FILTER (WHERE x.first_price)::text AS first_priced
      FROM stock_entry_positions e
      JOIN stock_ledger g ON g.id = e.entry_id
      CROSS JOIN LATERAL (
        -- Stock with no cost until now, or goods that came in with none: a first price, not a correction.
        SELECT e.revalued_kobo <> 0 AND (e.value_kobo IS NULL OR (
          SELECT b.average_millikobo FROM stock_entry_positions b
           WHERE b.tenant_id = e.tenant_id AND b.station_id = e.station_id AND b.product_id = e.product_id
             AND (b.counts_at, b.tie_rank, b.entry_id) < (e.counts_at, e.tie_rank, e.entry_id)
           ORDER BY b.counts_at DESC, b.tie_rank DESC, b.entry_id DESC LIMIT 1) IS NULL) AS first_price) x
     WHERE e.tenant_id = ${TENANT} AND e.station_id = ${stationId}
       AND e.counts_at >= ${moments.from.toISOString()}::timestamptz
       AND e.counts_at < ${moments.to.toISOString()}::timestamptz
     GROUP BY e.product_id, g.entry_type`);

  const sales = new Map<string, ProductSales>();
  const stock = new Map<string, ItemStock>();
  const saleOf = (productId: string) => at(sales, productId, () => noSales(productId));
  const stockOf = (productId: string) => at(stock, productId, () => noMoves(productId));
  let uncostedLosses = 0;
  let writeOffs = false;
  let countsKnown = false;
  let countsMissing = false;
  for (const row of sold) {
    if (row.kind === 'void') {
      const item = stockOf(row.product_id);
      if (row.costed) item.correctionsKobo += big(row.value);
      else item.firstPricedKobo += big(row.value);
      continue;
    }
    const line = saleOf(row.product_id);
    line.quantityMilli += big(row.quantity);
    line[row.costed ? 'costedSalesKobo' : 'uncostedSalesKobo'] += big(row.sales);
    line.costKobo += big(row.cost);
  }
  for (const row of returned) {
    const line = saleOf(row.product_id);
    line.quantityMilli -= big(row.quantity);
    line[row.costed ? 'costedSalesKobo' : 'uncostedSalesKobo'] -= big(row.sales);
    line.costKobo -= big(row.cost);
    const item = stockOf(row.product_id);
    if (!row.costed) {
      if (row.damaged) uncostedLosses += Number(row.entries);
      else item.firstPricedKobo += big(row.value);
    }
    // POS-09: damaged goods never come back into stock: what they cost is lost, whoever still has to approve it.
    else if (row.damaged) {
      item.writeOffsKobo += big(row.cost);
      writeOffs = true;
    } else item.correctionsKobo += big(row.value) - big(row.cost);
  }
  for (const row of moved) {
    const item = stockOf(row.product_id);
    item.correctionsKobo += big(row.corrected);
    item.firstPricedKobo += big(row.first_priced);
    const value = big(row.value);
    switch (row.kind) {
      case 'receipt':
      case 'opening':
        item.receivedKobo += value;
        break;
      // BR-MRT-03: a drum opened moves its value to another item: no profit and no loss.
      case 'transfer_in':
      case 'transfer_back':
      case 'drum_in':
        item.transferredInKobo += value;
        break;
      case 'transfer_out':
      case 'drum_out':
        item.transferredOutKobo -= value;
        break;
      case 'write_off':
        item.writeOffsKobo -= value;
        writeOffs ||= row.known !== '0';
        uncostedLosses += Number(row.missing);
        break;
      case 'count':
      case 'count_correction':
        item.countDifferencesKobo += value;
        countsKnown ||= row.known !== '0';
        countsMissing ||= row.missing !== '0';
        uncostedLosses += Number(row.missing);
        break;
      // sale, sale_void, return: read above, by their till's day. A reversal did not happen (value 0).
    }
  }
  const [open] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(tillSessions)
    .where(
      and(
        eq(tillSessions.stationId, stationId),
        eq(tillSessions.status, 'open'),
        gte(tillSessions.tradingDay, period.from),
        lte(tillSessions.tradingDay, period.to),
      ),
    );
  const { rows: any } = await tx.execute<{ till: boolean; posted: boolean }>(sql`
    SELECT EXISTS (${tills}) AS till,
           EXISTS (SELECT 1 FROM stock_counts c
                    WHERE c.tenant_id = ${TENANT} AND c.station_id = ${stationId} AND c.status = 'posted'
                      AND c.posted_at >= ${moments.from.toISOString()}::timestamptz
                      AND c.posted_at < ${moments.to.toISOString()}::timestamptz) AS posted`);
  return {
    sales: [...sales.values()],
    stock: [...stock.values()],
    uncostedLosses,
    openTills: open!.count,
    recorded: {
      sales: any[0]!.till,
      writeOffs,
      counts: countsKnown || (any[0]!.posted && !countsMissing),
      moves: stock.size > 0,
    },
  };
}

/**
 * INV-10: shop goods the station sent that did not all arrive, at the cost they left with, on the day the
 * arrival was recorded. Null when nothing it sent arrived in the period, or no cost of what was lost is known. TODO(PRD-GAP): whose loss is it? Meanwhile the sender's, as its stock went down.
 */
export async function goodsLostOnTheWay(
  tx: TenantTx,
  stationId: string,
  period: Period,
): Promise<{ kobo: bigint | null; uncosted: number }> {
  const moments = await periodMoments(tx, period);
  const { rows } = await tx.execute<{ sent: string; arrived: string; cost: string | null }>(sql`
    SELECT l.quantity_milli::text AS sent, n.received_milli::text AS arrived,
           e.unit_cost_millikobo::text AS cost
      FROM stock_transfers t
      JOIN stock_transfer_arrivals a ON a.tenant_id = t.tenant_id AND a.transfer_id = t.id
      JOIN stock_transfer_lines l ON l.tenant_id = t.tenant_id AND l.transfer_id = t.id
      JOIN stock_transfer_arrival_lines n ON n.tenant_id = t.tenant_id AND n.arrival_id = a.id AND n.transfer_line_id = l.id
      LEFT JOIN stock_ledger g ON g.tenant_id = t.tenant_id AND g.entry_type = 'transfer_out' AND g.source_id = l.id
      LEFT JOIN stock_entry_positions e ON e.entry_id = g.id
     WHERE t.tenant_id = ${TENANT} AND t.station_id = ${stationId}
       AND a.arrived_at >= ${moments.from.toISOString()}::timestamptz
       AND a.arrived_at < ${moments.to.toISOString()}::timestamptz`);
  let kobo: bigint | null = null;
  let uncosted = 0;
  for (const row of rows) {
    const lost = BigInt(row.sent) - BigInt(row.arrived);
    if (lost === 0n) kobo ??= 0n;
    else if (row.cost === null) uncosted += 1;
    else kobo = (kobo ?? 0n) + stockValueKobo(lost, BigInt(row.cost));
  }
  return { kobo, uncosted };
}

/**
 * RPT-05, BR-WET-06: a station's fuel sales by product and what they cost, by the closing that counts of each
 * shift (SHF-17), at the average when the shift closed. TODO(PRD-GAP): a delivery in the middle of a shift:
 * its sales before the delivery cost the average after it too, as nobody records when each litre left.
 */
export async function fuelFigures(
  tx: TenantTx,
  stationId: string,
  period: Period,
  options: { losses: boolean },
): Promise<FuelFigures> {
  const inPeriod = and(
    eq(shifts.stationId, stationId),
    gte(shifts.tradingDay, period.from),
    lte(shifts.tradingDay, period.to),
  );
  const closings = await tx
    .selectDistinctOn([shiftClosings.shiftId], { id: shiftClosings.id })
    .from(shiftClosings)
    .innerJoin(shifts, eq(shifts.id, shiftClosings.shiftId))
    .where(and(inPeriod, ne(shifts.status, 'open')))
    .orderBy(shiftClosings.shiftId, sql`${shiftClosings.version} DESC`);
  const sold =
    closings.length === 0
      ? []
      : await tx
          .select({
            closingId: shiftClosingSegments.closingId,
            productId: shiftNozzles.productId,
            soldMilli: sql<string>`sum(${shiftClosingSegments.soldMilli})`,
            valueKobo: sql<string>`sum(${shiftClosingSegments.valueKobo})`,
          })
          .from(shiftClosingSegments)
          .innerJoin(
            shiftNozzles,
            and(
              eq(shiftNozzles.shiftId, shiftClosingSegments.shiftId),
              eq(shiftNozzles.nozzleId, shiftClosingSegments.nozzleId),
            ),
          )
          .where(
            inArray(
              shiftClosingSegments.closingId,
              closings.map((closing) => closing.id),
            ),
          )
          .groupBy(shiftClosingSegments.closingId, shiftNozzles.productId);
  const moments = await periodMoments(tx, period);
  const tankDays = options.losses
    ? await reconcile(tx, stationId, reportDays(period.from, period.to))
    : [];
  const arrivals = options.losses
    ? await tx
        .select({
          transferId: tankTransfers.id,
          productId: tankTransfers.productId,
          sentMilli: tankTransfers.sentMilli,
          receivedMilli: tankTransferArrivals.receivedMilli,
        })
        .from(tankTransferArrivals)
        .innerJoin(tankTransfers, eq(tankTransfers.id, tankTransferArrivals.transferId))
        .where(
          and(
            eq(tankTransfers.stationId, stationId),
            gte(tankTransferArrivals.arrivedAt, moments.from),
            lt(tankTransferArrivals.arrivedAt, moments.to),
          ),
        )
    : [];
  const productIds = [
    ...new Set([...sold, ...tankDays, ...arrivals].map(({ productId }) => productId)),
  ];
  const { moves, deliveries } = await fuelMoves(tx, stationId, productIds);

  const sales = new Map<string, ProductSales>();
  let differenceKobo: bigint | null = null;
  let tankDaysOut = 0;
  let uncostedLosses = 0;
  let lostOnTheWayKobo: bigint | null = null;
  const arrivalsWithoutCost: FuelFigures['arrivalsWithoutCost'] = [];
  const today = tradingDayOf(new Date(), moments.dayStart);
  for (const productId of productIds) {
    const own = moves.filter((move) => move.productId === productId);
    const moveOf = new Map(own.map((move) => [move.id, move]));
    const steps = fuelSteps(own).filter((step) => step.event.stationId === stationId);
    const unpriced = steps.filter(
      (step) =>
        step.event.type === 'transfer_in' &&
        step.happened &&
        step.unitCostMillikobo === null &&
        step.countsAt < moments.to,
    ).length;
    if (unpriced > 0) arrivalsWithoutCost.push({ productId, count: unpriced });
    const from = (type: FuelMoveRow['type'], sourceType: string) => {
      const found = new Map<string, StockStep[]>();
      for (const step of steps) {
        const move = moveOf.get(step.event.id)!;
        if (move.type === type && move.sourceType === sourceType)
          at(found, move.sourceId, () => []).push(step);
      }
      return found;
    };
    const costOf = from('sale', 'shift_closing');
    for (const row of sold.filter((each) => each.productId === productId)) {
      const line = at(sales, productId, () => noSales(productId));
      const value = BigInt(row.valueKobo);
      line.quantityMilli += BigInt(row.soldMilli);
      const cost = soldFuelCost(BigInt(row.soldMilli), costOf.get(row.closingId) ?? []);
      line[cost === null ? 'uncostedSalesKobo' : 'costedSalesKobo'] += value;
      line.costKobo += cost ?? 0n;
    }
    const sentAt = from('transfer_out', 'transfer');
    for (const arrival of arrivals.filter((each) => each.productId === productId)) {
      const cost = sentAt.get(arrival.transferId)?.[0]?.unitCostMillikobo ?? null;
      const lost = arrival.sentMilli - arrival.receivedMilli;
      if (lost === 0n) lostOnTheWayKobo ??= 0n;
      else if (cost === null) uncostedLosses += 1;
      else lostOnTheWayKobo = (lostOnTheWayKobo ?? 0n) + stockValueKobo(lost, cost);
    }
    // WET-07: each tank day by its dips, at the average when the day ended.
    for (const [index, day] of reportDays(period.from, period.to).entries()) {
      if (day > today) break;
      const ends = tradingDayBounds(day, moments.dayStart).to.getTime();
      for (const tank of tankDays.filter((each) => each.productId === productId)) {
        const reconciled = tank.days[index]!;
        if (!reconciled.final || reconciled.varianceMilli === null) {
          tankDaysOut += 1;
          continue;
        }
        const variance = BigInt(reconciled.varianceMilli);
        if (variance === 0n) {
          differenceKobo ??= 0n;
          continue;
        }
        const last = steps.findLast((step) => step.countsAt.getTime() < ends);
        const average = last?.after.averageMillikobo ?? null;
        if (average === null) uncostedLosses += 1;
        else differenceKobo = (differenceKobo ?? 0n) + stockValueKobo(variance, average);
      }
    }
  }
  const [open] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(shifts)
    .where(and(inPeriod, eq(shifts.status, 'open')));
  return {
    sales: [...sales.values()],
    differenceKobo,
    tankDaysOut,
    uncostedLosses,
    lostOnTheWayKobo,
    closedShifts: closings.length,
    openShifts: open!.count,
    arrivalsWithoutCost,
    deliveriesWithoutCost: productIds.flatMap((productId) => {
      const days = deliveries
        .filter(
          (each) =>
            each.productId === productId && each.landedKobo === null && each.at < moments.to,
        )
        .map((each) => each.tradingDay)
        .sort();
      return days.length === 0 ? [] : [{ productId, count: days.length, since: days[0]! }];
    }),
  };
}

/** The names a margin shows its products by, archived ones too. */
export async function productNames(tx: TenantTx, ids: readonly string[]) {
  const found = new Map<string, { name: string; unit: string; kind: string }>();
  const all = [...new Set(ids)];
  for (let start = 0; start < all.length; start += 1000)
    for (const row of await tx
      .select({ id: products.id, name: products.name, unit: products.unit, kind: products.kind })
      .from(products)
      .where(inArray(products.id, all.slice(start, start + 1000))))
      found.set(row.id, row);
  return found;
}

function at<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  let held = map.get(key);
  if (held === undefined) map.set(key, (held = make()));
  return held;
}

const noSales = (productId: string): ProductSales => ({
  productId,
  quantityMilli: 0n,
  costedSalesKobo: 0n,
  costKobo: 0n,
  uncostedSalesKobo: 0n,
});

const noMoves = (productId: string): ItemStock => ({
  productId,
  receivedKobo: 0n,
  transferredInKobo: 0n,
  transferredOutKobo: 0n,
  writeOffsKobo: 0n,
  countDifferencesKobo: 0n,
  correctionsKobo: 0n,
  firstPricedKobo: 0n,
});
