import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  goodsReceiptLines,
  goodsReceipts,
  inArray,
  isNull,
  lte,
  ne,
  or,
  products,
  sql,
  type SQL,
  stations,
  stockCountItems,
  stockCounts,
  stockEntryPositions,
  stockLedger,
  stockTransferArrivals,
  stockTransferLines,
  stockTransferTakeBacks,
  stockTransfers,
  suppliers,
  tenants,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  DEFAULT_TRADING_DAY_START,
  effectiveGrant,
  onTheWayFrom,
  stockMovements,
  stockValuation,
  tradingDayBounds,
  tradingDayOf,
  type SentGoods,
  type StockEvent,
} from '@dip-ledger/domain';
import type {
  StockLevelRow,
  StockMovements,
  StockValuation,
  StockValuationQuery,
  SupplierPriceRow,
} from '@dip-ledger/contracts';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { assertInScope, refuse } from '../setup/setup-access.js';
import { tenantContext } from '../staff/staff-access.js';
import { ledgerEvents, positionOf, positionsAt } from './stock-positions.js';

/**
 * INV-01, BR-MRT-01: a station's mart stock, worked out on read from the ledger (ADR 0021): stock on hand
 * is the sum of entries, and the average cost per base unit is replayed from the receipts' costs. No
 * figure is stored but as a position worked out from the ledger (ADR 0023). INV-11: a supplier's prices, from posted receipts.
 */
@Injectable()
export class StockLevelsService {
  constructor(@Inject(TENANT_DATABASE) private readonly db: TenantDatabase) {}

  /** The station's shop items with their stock; the average cost only with supplier.manage. */
  levels(auth: TenantAuth, stationId: string): Promise<StockLevelRow[]> {
    assertInScope(auth, 'purchase.order.create', stationId);
    const seesCost = effectiveGrant(auth.assignments, 'supplier.manage', stationId) !== null;
    // INV-05 (CTO, 29 Dec): a count is blind. While an item is in an open count, only those who may approve
    // counts see its quantity; to everyone else it is "Being counted".
    const seesCounted =
      effectiveGrant(auth.assignments, 'stock.adjustment.approve', stationId) !== null;
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [station] = await tx
        .select({ id: stations.id })
        .from(stations)
        .where(eq(stations.id, stationId));
      if (!station) throw new NotFoundException('No such station');
      const items = await tx
        .select({ id: products.id, name: products.name, unit: products.unit })
        .from(products)
        .where(and(eq(products.kind, 'mart'), isNull(products.archivedAt)))
        .orderBy(asc(sql`lower(${products.name})`));
      const positions = await positionsAt(tx, stationId);
      const counting = new Set(
        (
          await tx
            .selectDistinct({ productId: stockCountItems.productId })
            .from(stockCountItems)
            .innerJoin(stockCounts, eq(stockCounts.id, stockCountItems.countId))
            .where(and(eq(stockCountItems.stationId, stationId), eq(stockCounts.status, 'open')))
        ).map((row) => row.productId),
      );
      const onTheWay = await goodsOnTheWay(tx, stationId);
      return items.map((item) => {
        const position = positionOf(positions, item.id);
        const beingCounted = counting.has(item.id);
        return {
          productId: item.id,
          productName: item.name,
          unit: item.unit,
          onHandMilli: beingCounted && !seesCounted ? null : position.onHandMilli.toString(),
          beingCounted,
          averageMillikobo:
            seesCost && position.averageMillikobo !== null
              ? position.averageMillikobo.toString()
              : null,
          costMissing: position.averageMillikobo === null,
          incomingMilli: (onTheWay.incoming.get(item.id) ?? 0n).toString(),
          outgoingMilli: (onTheWay.outgoing.get(item.id) ?? 0n).toString(),
        };
      });
    });
  }

  /**
   * INV-13: the station's stock at the end of a past trading day (or now, for today): quantity, average
   * cost and value per item, and the total. Averages are costs, so supplier.manage only. Items with no
   * stock then are left out; an item never received at a price is "Cost missing", never ₦0.
   */
  valuation(auth: TenantAuth, query: StockValuationQuery, now: Date): Promise<StockValuation> {
    assertInScope(auth, 'supplier.manage', query.stationId);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [station] = await tx
        .select({ id: stations.id, name: stations.name })
        .from(stations)
        .where(eq(stations.id, query.stationId));
      if (!station) throw new NotFoundException('No such station');
      const [tenant] = await tx.select({ dayStart: tenants.tradingDayStart }).from(tenants);
      const dayStart = tenant?.dayStart.slice(0, 5) ?? DEFAULT_TRADING_DAY_START;
      const today = tradingDayOf(now, dayStart);
      const day = query.day ?? today;
      if (day > today) refuse('VALUATION_DAY_AHEAD', 'The stock can be valued up to today only');
      // The end of the day: the last moment before the next one starts.
      const until =
        day === today ? now : new Date(tradingDayBounds(day, dayStart).to.getTime() - 1);
      const { valued, away } = await stationValuation(tx, station.id, until);
      // Archived items too: one archived with stock still has value.
      const ids = [...new Set([...valued.items.keys(), ...away.items.keys()])];
      const items =
        ids.length === 0
          ? []
          : await tx
              .select({ id: products.id, name: products.name, unit: products.unit })
              .from(products)
              .where(inArray(products.id, ids))
              .orderBy(asc(sql`lower(${products.name})`), asc(products.id));
      return {
        stationId: station.id,
        stationName: station.name,
        day,
        today,
        at: until.toISOString(),
        totalValueKobo: valued.totalKobo.toString(),
        costMissing: valued.costMissing,
        rows: items.flatMap((item) => {
          const position = valued.items.get(item.id);
          if (!position) return [];
          return [
            {
              productId: item.id,
              productName: item.name,
              unit: item.unit,
              onHandMilli: position.onHandMilli.toString(),
              averageMillikobo: position.averageMillikobo?.toString() ?? null,
              valueKobo: position.valueKobo?.toString() ?? null,
            },
          ];
        }),
        onTheWay: {
          totalValueKobo: away.totalKobo.toString(),
          costMissing: away.costMissing,
          rows: items.flatMap((item) => {
            const sent = away.items.get(item.id);
            if (!sent) return [];
            return [
              {
                productId: item.id,
                productName: item.name,
                unit: item.unit,
                quantityMilli: sent.quantityMilli.toString(),
                valueKobo: sent.valueKobo?.toString() ?? null,
              },
            ];
          }),
        },
      };
    });
  }

  /**
   * INV-01: an item's stock-ledger entries at the station, the latest first, each with the stock on hand
   * after it. Quantities only, no costs. While the item is in an open count, only those who may approve
   * counts see them: the count is blind (CTO, 29 Dec).
   */
  movements(
    auth: TenantAuth,
    productId: string,
    stationId: string,
    limit = MOVEMENTS_SHOWN,
  ): Promise<StockMovements> {
    assertInScope(auth, 'purchase.order.create', stationId);
    const seesCounted =
      effectiveGrant(auth.assignments, 'stock.adjustment.approve', stationId) !== null;
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [station] = await tx
        .select({ id: stations.id })
        .from(stations)
        .where(eq(stations.id, stationId));
      const [item] = await tx
        .select({ id: products.id, name: products.name, unit: products.unit })
        .from(products)
        .where(and(eq(products.id, productId), eq(products.kind, 'mart')));
      if (!station || !item) throw new NotFoundException('No such item at this station');
      if (!seesCounted) {
        const [counting] = await tx
          .select({ id: stockCountItems.countId })
          .from(stockCountItems)
          .innerJoin(stockCounts, eq(stockCounts.id, stockCountItems.countId))
          .where(
            and(
              eq(stockCountItems.stationId, stationId),
              eq(stockCountItems.productId, productId),
              eq(stockCounts.status, 'open'),
            ),
          )
          .limit(1);
        if (counting)
          refuse(
            'ITEM_BEING_COUNTED',
            'This item is being counted: its stock shows after the count',
          );
      }
      const events = await itemEvents(tx, stationId, productId);
      const moves = stockMovements(events, stationId);
      return {
        productId: item.id,
        productName: item.name,
        unit: item.unit,
        stationId,
        onHandMilli: (moves.at(-1)?.onHandAfterMilli ?? 0n).toString(),
        total: moves.length,
        rows: moves
          .slice(-limit)
          .reverse()
          .map((move) => ({
            id: move.event.id,
            type: move.event.type,
            countsAt: move.countsAt.toISOString(),
            occurredAt: move.event.at.toISOString(),
            quantityMilli: move.event.quantityMilli.toString(),
            onHandAfterMilli: move.onHandAfterMilli.toString(),
            reversesId: move.event.reversesId ?? null,
          })),
      };
    });
  }

  /** INV-11: what the supplier charged, newest first, from receipts that are in stock. */
  prices(auth: TenantAuth, supplierId: string): Promise<SupplierPriceRow[]> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [supplier] = await tx
        .select({ id: suppliers.id })
        .from(suppliers)
        .where(eq(suppliers.id, supplierId));
      if (!supplier) throw new NotFoundException('No such supplier');
      const rows = await tx
        .select({
          lineId: goodsReceiptLines.id,
          receiptId: goodsReceipts.id,
          receivedAt: goodsReceipts.receivedAt,
          stationId: goodsReceipts.stationId,
          stationName: stations.name,
          productId: goodsReceiptLines.productId,
          productName: products.name,
          unitName: goodsReceiptLines.unitName,
          unitCostKobo: goodsReceiptLines.unitCostKobo,
        })
        .from(goodsReceiptLines)
        .innerJoin(goodsReceipts, eq(goodsReceipts.id, goodsReceiptLines.receiptId))
        .innerJoin(
          stations,
          and(
            eq(stations.tenantId, goodsReceipts.tenantId),
            eq(stations.id, goodsReceipts.stationId),
          ),
        )
        .innerJoin(products, eq(products.id, goodsReceiptLines.productId))
        .where(and(eq(goodsReceipts.supplierId, supplierId), eq(goodsReceipts.status, 'posted')))
        .orderBy(desc(goodsReceipts.receivedAt), asc(goodsReceiptLines.lineNo))
        .limit(500);
      return rows
        .filter((row) => effectiveGrant(auth.assignments, 'supplier.manage', row.stationId))
        .map((row) => ({
          lineId: row.lineId,
          receiptId: row.receiptId,
          receivedAt: row.receivedAt.toISOString(),
          stationName: row.stationName,
          productId: row.productId,
          productName: row.productName,
          unitName: row.unitName,
          unitCostKobo: row.unitCostKobo.toString(),
        }));
    });
  }
}

/**
 * INV-13: a station's stock at a moment, valued, and what had left it and not arrived by then, which is outside the
 * total (INV-10, CTO 1 Jan 2027). The Stock value page and the valuation report (RPT-08) both read this.
 */
export async function stationValuation(tx: TenantTx, stationId: string, until: Date) {
  const valued = stockValuation(await positionsAt(tx, stationId, { until }));
  const away = onTheWayFrom(await sentFrom(tx, stationId, until), until);
  return { valued, away };
}

/** INV-01: the latest entries an item's movements show; the balance is worked out from all of them. */
const MOVEMENTS_SHOWN = 300;

/**
 * INV-10: shop stock sent and not arrived yet, by item: coming to the station (not in its stock yet) and
 * gone from it to another (already out of its stock).
 */
export async function goodsOnTheWay(
  tx: TenantTx,
  stationId: string,
): Promise<{ incoming: Map<string, bigint>; outgoing: Map<string, bigint> }> {
  const rows = await tx
    .select({
      productId: stockTransferLines.productId,
      quantityMilli: stockTransferLines.quantityMilli,
      fromStationId: stockTransfers.stationId,
    })
    .from(stockTransferLines)
    .innerJoin(
      stockTransfers,
      and(
        eq(stockTransfers.tenantId, stockTransferLines.tenantId),
        eq(stockTransfers.id, stockTransferLines.transferId),
      ),
    )
    .where(
      and(
        eq(stockTransfers.status, 'sent'),
        or(eq(stockTransfers.stationId, stationId), eq(stockTransfers.toStationId, stationId)),
      ),
    );
  const incoming = new Map<string, bigint>();
  const outgoing = new Map<string, bigint>();
  for (const row of rows) {
    const into = row.fromStationId === stationId ? outgoing : incoming;
    into.set(row.productId, (into.get(row.productId) ?? 0n) + row.quantityMilli);
  }
  return { incoming, outgoing };
}

/**
 * INV-10, INV-13: what the station had sent by a moment and what had not ended by then, with the cost it
 * left with. `onTheWayFrom` decides what was on the way. Read after `positionsAt`, which brings the costs up
 * to date.
 */
async function sentFrom(tx: TenantTx, stationId: string, until: Date): Promise<SentGoods[]> {
  const rows = await tx
    .select({
      productId: stockTransferLines.productId,
      sentAt: stockTransfers.sentAt,
      quantityMilli: stockTransferLines.quantityMilli,
      costMillikobo: stockEntryPositions.unitCostMillikobo,
      arrivedAt: stockTransferArrivals.arrivedAt,
      takenBackAt: stockTransferTakeBacks.takenBackAt,
    })
    .from(stockTransfers)
    .innerJoin(stockTransferLines, eq(stockTransferLines.transferId, stockTransfers.id))
    .innerJoin(
      stockLedger,
      and(
        eq(stockLedger.entryType, 'transfer_out'),
        eq(stockLedger.sourceId, stockTransferLines.id),
      ),
    )
    .innerJoin(stockEntryPositions, eq(stockEntryPositions.entryId, stockLedger.id))
    .leftJoin(stockTransferArrivals, eq(stockTransferArrivals.transferId, stockTransfers.id))
    .leftJoin(stockTransferTakeBacks, eq(stockTransferTakeBacks.transferId, stockTransfers.id))
    .where(
      and(
        eq(stockTransfers.stationId, stationId),
        lte(stockTransfers.sentAt, until),
        or(isNull(stockTransferArrivals.arrivedAt), gt(stockTransferArrivals.arrivedAt, until)),
        or(
          isNull(stockTransferTakeBacks.takenBackAt),
          gt(stockTransferTakeBacks.takenBackAt, until),
        ),
      ),
    );
  return rows.map(({ arrivedAt, takenBackAt, ...sent }) => ({
    ...sent,
    endedAt: arrivedAt ?? takenBackAt,
  }));
}

/**
 * INV-01: an item's entries at the station, for its movements. When it received some by transfer, every
 * other station's entries too: an arrival counts no earlier than its sending.
 */
async function itemEvents(
  tx: TenantTx,
  stationId: string,
  productId: string,
): Promise<StockEvent[]> {
  const of = async (where: SQL) =>
    (await ledgerEvents(tx, and(eq(stockLedger.productId, productId), where))).map(
      (row) => row.event,
    );
  const own = await of(eq(stockLedger.stationId, stationId));
  return own.some((event) => event.type === 'transfer_in')
    ? [...own, ...(await of(ne(stockLedger.stationId, stationId)))]
    : own;
}
