import {
  and,
  eq,
  fuelSales,
  fuelSaleVoids,
  inArray,
  isNull,
  martSaleLines,
  martSales,
  martSaleVoids,
  promotions,
  shifts,
  sql,
  type TenantTx,
} from '@dip-ledger/db';
import {
  BASE_FACTOR_MILLI,
  baseQuantityMilli,
  buyXGetYFreeMilli,
  formatNaira,
  fuelSaleEarnsFreeItem,
  lineAmountKobo,
  promotionRunning,
  type Promotion,
} from '@dip-ledger/domain';
import type { martSaleUpload } from '@dip-ledger/contracts';
import { SyncRejection, type SyncContext } from '../sync/sync-handlers.js';

type Line = (typeof martSaleUpload)['_output']['lines'][number];

/**
 * POS-06: the free items of a sale, checked again on the server. A free line is the promotion's free
 * item in its base unit, its whole amount taken off; it is never more than the promotion gives.
 * - buy-X-get-Y: for every whole X of the item bought in the same sale (its free lines aside).
 * - free item with fuel: one fuel sale above ₦N, from today at this station, earns it once.
 *   TODO(PRD-GAP): the PRD does not say how a fuel purchase is shown at the till. The cashier picks the
 *   fuel sale from today's at the station; each counts once, and shifts kept in totals mode have none.
 * A promotion stopped after an offline sale still covers it: it was running when the sale was made.
 *
 * Two offline phones may give a free item on the same fuel sale, or on one voided before the phone heard.
 * The goods and the money have changed hands by then, so the sale is applied, and each such free item is
 * returned as a note for the managers' "Needs attention". What an honest phone cannot make is refused.
 */
export async function checkFreeLines(
  tx: TenantTx,
  lines: readonly Line[],
  /** Thousandths of the base unit in one of each line's pack, by line id. */
  factorOf: ReadonlyMap<string, bigint>,
  context: SyncContext,
  tradingDay: string,
): Promise<string[]> {
  if (lines.some((line) => line.fuel_sale_id && !line.promotion_id))
    throw new SyncRejection('INVALID_RECORD', 'A fuel sale gives a free item only by a promotion.');
  const freeLines = lines.filter((line) => line.promotion_id);
  if (freeLines.length === 0) return [];

  const ids = [...new Set(freeLines.map((line) => line.promotion_id!))];
  const found = await tx
    .select()
    .from(promotions)
    .where(and(inArray(promotions.id, ids), eq(promotions.stationId, context.stationId)));
  const promotionOf = new Map(found.map((row) => [row.id, row]));

  for (const line of freeLines) {
    const promotion = promotionOf.get(line.promotion_id!);
    if (!promotion || !promotionRunning(asPromotion(promotion), context.deviceAt))
      throw new SyncRejection(
        'PROMOTION_NOT_RUNNING',
        'A free item was given by a promotion that was not running at this station.',
      );
    if (
      line.product_id !== promotion.freeProductId ||
      line.unit_id !== null ||
      line.price_source !== 'retail' ||
      line.line_discount_kobo !== lineAmountKobo(line.quantity_milli, line.unit_price_kobo)
    )
      throw new SyncRejection('INVALID_RECORD', `“${promotion.name}” gives its own item, free.`);
    if (promotion.kind === 'buy_x_get_y' && line.fuel_sale_id)
      throw new SyncRejection('INVALID_RECORD', `“${promotion.name}” needs no fuel sale.`);
  }

  for (const promotion of found) {
    const given = freeLines
      .filter((line) => line.promotion_id === promotion.id)
      .reduce((sum, line) => sum + baseQuantityMilli(line.quantity_milli, BASE_FACTOR_MILLI), 0n);
    if (promotion.kind !== 'buy_x_get_y') continue;
    const bought = lines
      .filter((line) => !line.promotion_id && line.product_id === promotion.productId)
      .reduce(
        (sum, line) => sum + baseQuantityMilli(line.quantity_milli, factorOf.get(line.id)!),
        0n,
      );
    if (given > buyXGetYFreeMilli(asPromotion(promotion), bought))
      throw new SyncRejection(
        'PROMOTION_NOT_EARNED',
        `This sale gives more free items than “${promotion.name}” earns.`,
      );
  }

  const withFuel = freeLines.filter(
    (line) => promotionOf.get(line.promotion_id!)!.kind === 'fuel_free_item',
  );
  if (withFuel.length === 0) return [];
  if (withFuel.some((line) => !line.fuel_sale_id))
    throw new SyncRejection('INVALID_RECORD', 'A free item with fuel needs its fuel sale.');
  const fuelIds = withFuel.map((line) => line.fuel_sale_id!);
  if (new Set(fuelIds).size !== fuelIds.length)
    throw new SyncRejection('FUEL_SALE_USED', 'A fuel sale gives one free item at most.');
  // Two sales on one fuel sale are checked one after the other, so the second sees the first.
  for (const fuelId of [...fuelIds].sort())
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`fuel_sale:${fuelId}`}))`);
  const sales = await tx
    .select({
      id: fuelSales.id,
      amountKobo: fuelSales.amountKobo,
      tradingDay: fuelSales.tradingDay,
      soldAt: fuelSales.soldAt,
      mode: shifts.mode,
    })
    .from(fuelSales)
    .innerJoin(shifts, eq(shifts.id, fuelSales.shiftId))
    .where(and(inArray(fuelSales.id, fuelIds), eq(fuelSales.stationId, context.stationId)));
  const saleOf = new Map(sales.map((sale) => [sale.id, sale]));
  const voided = await tx
    .select({ saleId: fuelSaleVoids.saleId, voidedAt: fuelSaleVoids.voidedAt })
    .from(fuelSaleVoids)
    .where(inArray(fuelSaleVoids.saleId, fuelIds));
  const voidOf = new Map(voided.map((each) => [each.saleId, each.voidedAt]));
  // POS-09: a mart sale voided gives its fuel sale back; a return does not.
  const used = await tx
    .select({ fuelSaleId: martSaleLines.fuelSaleId, receiptNo: martSales.receiptNo })
    .from(martSaleLines)
    .innerJoin(martSales, eq(martSales.id, martSaleLines.saleId))
    .leftJoin(martSaleVoids, eq(martSaleVoids.saleId, martSales.id))
    .where(and(inArray(martSaleLines.fuelSaleId, fuelIds), isNull(martSaleVoids.id)));
  const usedOn = new Map<string, string[]>();
  for (const row of used)
    usedOn.set(row.fuelSaleId!, [...(usedOn.get(row.fuelSaleId!) ?? []), row.receiptNo]);

  const notes: string[] = [];
  for (const line of withFuel) {
    const promotion = asPromotion(promotionOf.get(line.promotion_id!)!);
    const sale = saleOf.get(line.fuel_sale_id!);
    if (!sale || sale.mode === 'totals' || sale.tradingDay !== tradingDay)
      throw new SyncRejection(
        'FUEL_SALE_NOT_FOUND',
        'The fuel sale is not one of today’s at this station.',
      );
    if (!fuelSaleEarnsFreeItem(promotion, sale.amountKobo))
      throw new SyncRejection(
        'PROMOTION_NOT_EARNED',
        'That fuel sale is too small for the free item.',
      );
    if (baseQuantityMilli(line.quantity_milli, BASE_FACTOR_MILLI) > promotion.freeQuantityMilli)
      throw new SyncRejection(
        'PROMOTION_NOT_EARNED',
        'This sale gives more free items than the fuel sale earns.',
      );
    const fuel = `the ₦${formatNaira(sale.amountKobo)} fuel sale`;
    const before = usedOn.get(sale.id);
    if (before)
      notes.push(`${fuel} had already given its free item on receipt ${before.join(', ')}`);
    const voidedAt = voidOf.get(sale.id);
    if (voidedAt && voidedAt.getTime() <= context.deviceAt.getTime())
      notes.push(`${fuel} was voided before this sale`);
  }
  return notes;
}

export function asPromotion(row: typeof promotions.$inferSelect): Promotion {
  return {
    kind: row.kind as Promotion['kind'],
    productId: row.productId,
    buyQuantityMilli: row.buyQuantityMilli,
    freeProductId: row.freeProductId,
    freeQuantityMilli: row.freeQuantityMilli,
    minFuelKobo: row.minFuelKobo,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    cancelledAt: row.cancelledAt,
  };
}
