import type { FuelPrices, PumpState } from './local-sync';

// SET-06, SET-10, SET-11: how the synced setup rows become what the screens show. Pure, so it is
// tested without native SQLite.

export interface ProductRow {
  id: string;
  name: string;
  unit: string;
}
export interface PriceRow {
  product_id: string;
  station_id: string | null;
  /** Read as text: an amount never passes through a floating-point number (BR-NUM-01). */
  price_kobo: string;
  effective_at: string;
  ends_at: string | null;
}
export interface PumpRow {
  id: string;
  name: string;
  out_of_service_at: string | null;
  out_of_service_reason: string | null;
}
export interface NozzleRow {
  pump_id: string;
  name: string;
}
/** A change made on this device that the server has not answered yet, oldest first. */
export interface PumpEventRow {
  pump_id: string;
  out_of_service: number;
  reason: string | null;
}

/** Postgres timestamps arrive as `2026-12-19 10:00:00.123Z`, which Hermes only reads with a `T`. */
export function syncedTime(text: string): Date {
  return new Date(text.replace(' ', 'T'));
}

export function fuelPrices(
  products: readonly ProductRow[],
  prices: readonly PriceRow[],
): FuelPrices[] {
  return products.map((product) => ({
    productId: product.id,
    name: product.name,
    unit: product.unit,
    prices: prices
      .filter((price) => price.product_id === product.id)
      .map((price) => ({
        productId: price.product_id,
        unitId: null,
        stationId: price.station_id,
        priceKobo: BigInt(price.price_kobo),
        effectiveAt: syncedTime(price.effective_at),
        endsAt: price.ends_at ? syncedTime(price.ends_at) : null,
      })),
  }));
}

export function pumpStates(
  pumps: readonly PumpRow[],
  nozzles: readonly NozzleRow[],
  pending: readonly PumpEventRow[],
): PumpState[] {
  return pumps.map((pump) => {
    const last = pending.filter((event) => event.pump_id === pump.id).at(-1);
    const outOfService = last ? last.out_of_service === 1 : pump.out_of_service_at !== null;
    const reason = last ? last.reason : pump.out_of_service_reason;
    return {
      id: pump.id,
      name: pump.name,
      nozzles: nozzles.filter((nozzle) => nozzle.pump_id === pump.id).map((nozzle) => nozzle.name),
      outOfService,
      reason: outOfService ? reason : null,
    };
  });
}
