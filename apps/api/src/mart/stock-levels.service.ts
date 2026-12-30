import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  goodsReceiptLines,
  goodsReceipts,
  inArray,
  isNull,
  products,
  sql,
  stations,
  stockCountItems,
  stockCountLines,
  stockCounts,
  stockLedger,
  suppliers,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  effectiveGrant,
  positionAt,
  type StockEntryType,
  type StockEvent,
} from '@dip-ledger/domain';
import type { StockLevelRow, SupplierPriceRow } from '@dip-ledger/contracts';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { assertInScope } from '../setup/setup-access.js';
import { tenantContext } from '../staff/staff-access.js';

/**
 * INV-01, BR-MRT-01: a station's mart stock, worked out on read from the ledger (ADR 0021): stock on hand
 * is the sum of entries, and the average cost per base unit is replayed from the receipts' costs. No
 * figure is stored. INV-11: a supplier's prices, from posted receipts.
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
      const events = await stationEvents(tx, stationId);
      const counting = new Set(
        (
          await tx
            .selectDistinct({ productId: stockCountItems.productId })
            .from(stockCountItems)
            .innerJoin(stockCounts, eq(stockCounts.id, stockCountItems.countId))
            .where(and(eq(stockCountItems.stationId, stationId), eq(stockCounts.status, 'open')))
        ).map((row) => row.productId),
      );
      return items.map((item) => {
        const position = positionAt(events.get(item.id) ?? [], stationId);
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
        };
      });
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
 * Every stock-ledger entry of the station, by item, as the replay takes them: a receipt with the cost of
 * one base unit from its line, opening stock with the cost typed on its count line (BR-MRT-01), a
 * reversal with the entry it reverses.
 */
export async function stationEvents(
  tx: TenantTx,
  stationId: string,
  /** Only these items' entries; all the station's without. */
  productIds?: readonly string[],
): Promise<Map<string, StockEvent[]>> {
  const rows = await tx
    .select({
      id: stockLedger.id,
      productId: stockLedger.productId,
      type: stockLedger.entryType,
      at: stockLedger.occurredAt,
      quantityMilli: stockLedger.quantityMilli,
      reversesId: stockLedger.reversesId,
      costMillikobo: goodsReceiptLines.costMillikobo,
      openingCostMillikobo: stockCountLines.costMillikobo,
    })
    .from(stockLedger)
    .leftJoin(
      goodsReceiptLines,
      and(eq(stockLedger.entryType, 'receipt'), eq(goodsReceiptLines.id, stockLedger.sourceId)),
    )
    .leftJoin(
      stockCountLines,
      and(eq(stockLedger.entryType, 'opening'), eq(stockCountLines.id, stockLedger.sourceId)),
    )
    .where(
      and(
        eq(stockLedger.stationId, stationId),
        productIds ? inArray(stockLedger.productId, [...productIds]) : undefined,
      ),
    );
  const byItem = new Map<string, StockEvent[]>();
  for (const row of rows) {
    const event: StockEvent = {
      id: row.id,
      stationId,
      type: row.type as StockEntryType,
      at: row.at,
      quantityMilli: row.quantityMilli,
      ...(row.type === 'receipt' ? { costMillikobo: row.costMillikobo } : {}),
      // BR-MRT-01: opening stock enters at the cost typed on its count line, or "Cost missing".
      ...(row.type === 'opening' ? { costMillikobo: row.openingCostMillikobo } : {}),
      ...(row.reversesId ? { reversesId: row.reversesId } : {}),
    };
    const list = byItem.get(row.productId) ?? [];
    list.push(event);
    byItem.set(row.productId, list);
  }
  return byItem;
}
