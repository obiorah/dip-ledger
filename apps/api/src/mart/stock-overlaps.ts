import {
  and,
  eq,
  gt,
  gte,
  inArray,
  or,
  products,
  stockCountEntries,
  stockCounts,
  goodsReceiptLines,
  goodsReceipts,
  type TenantTx,
} from '@dip-ledger/db';
import type { StockOverlap } from '@dip-ledger/contracts';

/** A count that still stands, or stood: an open, waiting or posted one. */
const STANDING = ['open', 'pending_approval', 'posted'];

/**
 * INV-04, INV-05 (CTO, 29 Dec): items counted while goods of them waited for approval at the station. Goods
 * that wait are not in stock, and enter it when approved; so a figure counted while they waited, if it held
 * them, is a surplus that approving the receipt would add a second time. A receipt waited at a figure if it
 * came before it and was still waiting, or was approved after it.
 *
 * Give `receiptIds` for the receipts being approved, or `countId` for the count. One row per receipt, count
 * and item: the receipt's goods of the item, and the latest figure counted after they came.
 */
export async function stockOverlaps(
  tx: TenantTx,
  where: { stationId: string; receiptIds?: string[]; countId?: string },
): Promise<StockOverlap[]> {
  if (where.receiptIds && where.receiptIds.length === 0) return [];
  const rows = await tx
    .select({
      receiptId: goodsReceipts.id,
      receivedAt: goodsReceipts.receivedAt,
      lineId: goodsReceiptLines.id,
      productId: goodsReceiptLines.productId,
      productName: products.name,
      unit: products.unit,
      baseQuantityMilli: goodsReceiptLines.baseQuantityMilli,
      countId: stockCountEntries.countId,
      countedMilli: stockCountEntries.countedMilli,
      countedAt: stockCountEntries.countedAt,
    })
    .from(goodsReceiptLines)
    .innerJoin(goodsReceipts, eq(goodsReceipts.id, goodsReceiptLines.receiptId))
    .innerJoin(
      stockCountEntries,
      and(
        eq(stockCountEntries.tenantId, goodsReceiptLines.tenantId),
        eq(stockCountEntries.stationId, goodsReceiptLines.stationId),
        eq(stockCountEntries.productId, goodsReceiptLines.productId),
        gte(stockCountEntries.countedAt, goodsReceipts.receivedAt),
      ),
    )
    .innerJoin(stockCounts, eq(stockCounts.id, stockCountEntries.countId))
    .innerJoin(products, eq(products.id, goodsReceiptLines.productId))
    .where(
      and(
        eq(goodsReceipts.stationId, where.stationId),
        or(
          eq(goodsReceipts.status, 'pending_approval'),
          and(
            eq(goodsReceipts.status, 'posted'),
            gt(goodsReceipts.decidedAt, stockCountEntries.countedAt),
          ),
        ),
        inArray(stockCounts.status, STANDING),
        where.receiptIds ? inArray(goodsReceipts.id, where.receiptIds) : undefined,
        where.countId ? eq(stockCountEntries.countId, where.countId) : undefined,
      ),
    );

  const found = new Map<
    string,
    { overlap: StockOverlap; lines: Set<string>; waiting: bigint; latest: Date }
  >();
  for (const row of rows) {
    const key = `${row.receiptId}:${row.countId}:${row.productId}`;
    let each = found.get(key);
    if (!each) {
      each = {
        overlap: {
          productId: row.productId,
          productName: row.productName,
          unit: row.unit,
          receiptId: row.receiptId,
          receivedAt: row.receivedAt.toISOString(),
          waitingMilli: '0',
          countId: row.countId,
          countedMilli: row.countedMilli.toString(),
          countedAt: row.countedAt.toISOString(),
        },
        lines: new Set(),
        waiting: 0n,
        latest: row.countedAt,
      };
      found.set(key, each);
    }
    // Each line once, though it meets every figure of the item.
    if (!each.lines.has(row.lineId)) {
      each.lines.add(row.lineId);
      each.waiting += row.baseQuantityMilli;
    }
    if (row.countedAt > each.latest) {
      each.latest = row.countedAt;
      each.overlap.countedMilli = row.countedMilli.toString();
      each.overlap.countedAt = row.countedAt.toISOString();
    }
  }
  return [...found.values()]
    .map((each) => ({ ...each.overlap, waitingMilli: each.waiting.toString() }))
    .sort(
      (a, b) =>
        a.productName.localeCompare(b.productName) || a.receivedAt.localeCompare(b.receivedAt),
    );
}

/**
 * INV-04, INV-05: per item, the goods waiting for approval at the station now, in base thousandths: the
 * count screen tells the counter not to count them. Few receipts wait at a time, so all are read.
 */
export async function waitingGoods(tx: TenantTx, stationId: string): Promise<Map<string, bigint>> {
  const waiting = new Map<string, bigint>();
  const rows = await tx
    .select({
      productId: goodsReceiptLines.productId,
      baseQuantityMilli: goodsReceiptLines.baseQuantityMilli,
    })
    .from(goodsReceiptLines)
    .innerJoin(goodsReceipts, eq(goodsReceipts.id, goodsReceiptLines.receiptId))
    .where(
      and(eq(goodsReceipts.stationId, stationId), eq(goodsReceipts.status, 'pending_approval')),
    );
  for (const row of rows)
    waiting.set(row.productId, (waiting.get(row.productId) ?? 0n) + row.baseQuantityMilli);
  return waiting;
}
