import {
  and,
  deliveries,
  deliveryCosts,
  desc,
  eq,
  inArray,
  ne,
  tankLedger,
  type TenantTx,
} from '@dip-ledger/db';
import { landedCostKobo, type FuelMove } from '@dip-ledger/domain';
import { asCounted } from './tank-ledger-moves.js';

/** A delivery as its costs need it, with the latest cost entered (WET-06) and what it landed at. */
export interface CostedDelivery {
  id: string;
  productId: string;
  waybillMilli: bigint;
  receivedMilli: bigint;
  /** When its discharge ended: the moment it enters the average. */
  at: Date;
  tradingDay: string;
  cost: {
    productCostPerUnitKobo: bigint;
    freightKobo: bigint;
    otherCostsKobo: bigint;
    enteredAt: Date;
  } | null;
  landedKobo: bigint | null;
}

/** A change of the tanks' book stock: where it came from, and the trading day it counts in. */
export interface FuelMoveRow extends FuelMove {
  productId: string;
  tradingDay: string;
  sourceType: string;
  sourceId: string;
}

/**
 * BR-WET-06, WET-11: everything that moved a station's fuels, for their average cost: each delivery once, at its
 * latest cost, and every other ledger entry at the moment it counts (a reversal at its sale's, SHF-17). The
 * deliveries page and the margin reports (RPT-05) both read it, so they cost a litre the same.
 */
export async function fuelMoves(
  tx: TenantTx,
  stationId: string,
  productIds: readonly string[],
): Promise<{ deliveries: CostedDelivery[]; moves: FuelMoveRow[] }> {
  if (productIds.length === 0) return { deliveries: [], moves: [] };
  const received = await tx
    .select({
      id: deliveries.id,
      productId: deliveries.productId,
      waybillMilli: deliveries.waybillMilli,
      receivedMilli: deliveries.receivedMilli,
      at: deliveries.dischargeEndedAt,
      tradingDay: deliveries.tradingDay,
    })
    .from(deliveries)
    .where(
      and(eq(deliveries.stationId, stationId), inArray(deliveries.productId, [...productIds])),
    );
  const entered = await tx
    .select({
      deliveryId: deliveryCosts.deliveryId,
      productCostPerUnitKobo: deliveryCosts.productCostPerUnitKobo,
      freightKobo: deliveryCosts.freightKobo,
      otherCostsKobo: deliveryCosts.otherCostsKobo,
      enteredAt: deliveryCosts.enteredAt,
    })
    .from(deliveryCosts)
    .where(eq(deliveryCosts.stationId, stationId))
    .orderBy(desc(deliveryCosts.enteredAt), desc(deliveryCosts.receivedAt));
  const latestOf = new Map<string, (typeof entered)[number]>();
  for (const cost of entered)
    if (!latestOf.has(cost.deliveryId)) latestOf.set(cost.deliveryId, cost);
  const costed = received.map((delivery) => {
    const cost = latestOf.get(delivery.id) ?? null;
    return { ...delivery, cost, landedKobo: cost && landedCostKobo(cost, delivery.waybillMilli) };
  });
  const others = await asCounted(
    tx,
    await tx
      .select({
        id: tankLedger.id,
        productId: tankLedger.productId,
        entryType: tankLedger.entryType,
        quantityMilli: tankLedger.quantityMilli,
        occurredAt: tankLedger.occurredAt,
        tradingDay: tankLedger.tradingDay,
        reversesId: tankLedger.reversesId,
        sourceType: tankLedger.sourceType,
        sourceId: tankLedger.sourceId,
      })
      .from(tankLedger)
      .where(
        and(
          eq(tankLedger.stationId, stationId),
          inArray(tankLedger.productId, [...productIds]),
          ne(tankLedger.sourceType, 'delivery'),
        ),
      ),
  );
  return {
    deliveries: costed,
    moves: [
      ...costed.map((delivery): FuelMoveRow => ({
        id: delivery.id,
        productId: delivery.productId,
        type: 'delivery',
        at: delivery.at,
        quantityMilli: delivery.receivedMilli,
        landedKobo: delivery.landedKobo,
        tradingDay: delivery.tradingDay,
        sourceType: 'delivery',
        sourceId: delivery.id,
      })),
      ...others.map((entry): FuelMoveRow => ({
        id: entry.id,
        productId: entry.productId,
        type: entry.entryType as FuelMove['type'],
        at: entry.occurredAt,
        quantityMilli: entry.quantityMilli,
        tradingDay: entry.tradingDay,
        sourceType: entry.sourceType,
        sourceId: entry.sourceId,
        ...(entry.reversesId ? { reversesId: entry.reversesId } : {}),
      })),
    ],
  };
}
