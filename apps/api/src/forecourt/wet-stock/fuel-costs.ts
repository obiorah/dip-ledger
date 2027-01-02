import {
  and,
  deliveries,
  deliveryCosts,
  desc,
  eq,
  inArray,
  ne,
  tankLedger,
  tankTransferArrivals,
  tankTransfers,
  type TenantTx,
} from '@dip-ledger/db';
import { landedCostKobo, type FuelMove } from '@dip-ledger/domain';
import { asCounted } from './tank-ledger-moves.js';

/** A delivery as its costs need it, with the latest cost entered (WET-06) and what it landed at. */
export interface CostedDelivery {
  id: string;
  stationId: string;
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
  stationId: string;
  productId: string;
  tradingDay: string;
  sourceType: string;
  sourceId: string;
}

/**
 * WET-13: the station, and every station whose fuel has reached it by transfer, straight or through another one:
 * what arrives costs what it did where it came from.
 */
async function stationsBehind(
  tx: TenantTx,
  stationId: string,
  productIds: readonly string[],
): Promise<string[]> {
  const sent = await tx
    .selectDistinct({ from: tankTransfers.stationId, to: tankTransfers.toStationId })
    .from(tankTransfers)
    .where(
      and(
        inArray(tankTransfers.productId, [...productIds]),
        ne(tankTransfers.stationId, tankTransfers.toStationId),
      ),
    );
  const found = new Set([stationId]);
  // A set grows while it is walked, so a sender's own senders are found too.
  for (const station of found) for (const { from, to } of sent) if (to === station) found.add(from);
  return [...found];
}

/**
 * BR-WET-06, WET-11, WET-13: everything that moved a station's fuels, and those of the stations that sent it some, for their average cost: each delivery once, at its
 * latest cost, and every other ledger entry at the moment it counts (a reversal at its sale's, SHF-17). The
 * deliveries page and the margin reports (RPT-05) both read it, so they cost a litre the same. `deliveries` are the
 * station's own.
 */
export async function fuelMoves(
  tx: TenantTx,
  stationId: string,
  productIds: readonly string[],
): Promise<{ deliveries: CostedDelivery[]; moves: FuelMoveRow[] }> {
  if (productIds.length === 0) return { deliveries: [], moves: [] };
  const stationIds = await stationsBehind(tx, stationId, productIds);
  const received = await tx
    .select({
      id: deliveries.id,
      stationId: deliveries.stationId,
      productId: deliveries.productId,
      waybillMilli: deliveries.waybillMilli,
      receivedMilli: deliveries.receivedMilli,
      at: deliveries.dischargeEndedAt,
      tradingDay: deliveries.tradingDay,
    })
    .from(deliveries)
    .where(
      and(
        inArray(deliveries.stationId, stationIds),
        inArray(deliveries.productId, [...productIds]),
      ),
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
    .where(inArray(deliveryCosts.stationId, stationIds))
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
        stationId: tankLedger.stationId,
        productId: tankLedger.productId,
        entryType: tankLedger.entryType,
        quantityMilli: tankLedger.quantityMilli,
        occurredAt: tankLedger.occurredAt,
        tradingDay: tankLedger.tradingDay,
        reversesId: tankLedger.reversesId,
        sourceType: tankLedger.sourceType,
        sourceId: tankLedger.sourceId,
        arrivalOf: tankTransferArrivals.transferId,
      })
      .from(tankLedger)
      .leftJoin(
        tankTransferArrivals,
        and(
          eq(tankLedger.sourceType, 'transfer_arrival'),
          eq(tankTransferArrivals.id, tankLedger.sourceId),
        ),
      )
      .where(
        and(
          inArray(tankLedger.stationId, stationIds),
          inArray(tankLedger.productId, [...productIds]),
          ne(tankLedger.sourceType, 'delivery'),
        ),
      ),
  );
  return {
    deliveries: costed.filter((delivery) => delivery.stationId === stationId),
    moves: [
      ...costed.map((delivery): FuelMoveRow => ({
        id: delivery.id,
        stationId: delivery.stationId,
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
        stationId: entry.stationId,
        productId: entry.productId,
        type: entry.entryType as FuelMove['type'],
        at: entry.occurredAt,
        quantityMilli: entry.quantityMilli,
        tradingDay: entry.tradingDay,
        sourceType: entry.sourceType,
        sourceId: entry.sourceId,
        ...(entry.reversesId ? { reversesId: entry.reversesId } : {}),
        ...(entry.entryType === 'transfer_out' ? { transferId: entry.sourceId } : {}),
        ...(entry.entryType === 'transfer_in' && entry.arrivalOf
          ? { transferId: entry.arrivalOf }
          : {}),
      })),
    ],
  };
}
