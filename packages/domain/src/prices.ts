// BR-PRC-01, BR-PRC-02: which price is in force.

/** One price as it was set. Prices are never edited: a change is another one with a later effective time. */
export interface PriceRecord {
  productId: string;
  /** The pack it prices, or null for the product's base unit. */
  unitId?: string | null;
  /** The station it is for, or null for the whole company. */
  stationId: string | null;
  priceKobo: bigint;
  /** May be in the future (BR-PRC-02). */
  effectiveAt: Date;
  /** Station prices only: from this instant the company price applies (SET-10). */
  endsAt?: Date | null;
}

/**
 * BR-PRC-01: the price of a product at a station at an instant: the latest one already effective for
 * the station, or for the company when the station has none. Null when neither has a price yet. A
 * `stationId` of null asks for the company price.
 *
 * A station price may have an end (CTO decision, 19 Dec 2026). From then on the company price applies,
 * and an older station price does not come back. Two prices never share a product, unit, scope and
 * effective time: the second is refused when it is set.
 *
 * BR-PRC-02: on a device, pass `new Date(correctedTime(Date.now(), offset))` (clock.ts), never the device
 * clock as it is. A future price downloaded earlier then takes effect on time, offline too.
 */
export function priceInForce<P extends PriceRecord>(
  prices: readonly P[],
  productId: string,
  stationId: string | null,
  at: Date,
  unitId: string | null = null,
): P | null {
  let company: P | null = null;
  let station: P | null = null;
  for (const price of prices) {
    if (price.productId !== productId || (price.unitId ?? null) !== unitId) continue;
    if (price.effectiveAt > at) continue;
    if (price.stationId === null) {
      if (!company || price.effectiveAt > company.effectiveAt) company = price;
    } else if (price.stationId === stationId) {
      if (!station || price.effectiveAt > station.effectiveAt) station = price;
    }
  }
  if (station && !(station.endsAt && station.endsAt <= at)) return station;
  return company;
}

/** The next moment the amount changes, for the banner about a pending price (SET-11). */
export interface PriceChange<P> {
  at: Date;
  /** The price from then on. Null when a station price ends and the company has none. */
  price: P | null;
}

/** SET-11: the next change of the amount charged at a station after `at`, or null when none is known. */
export function nextPriceChange<P extends PriceRecord>(
  prices: readonly P[],
  productId: string,
  stationId: string | null,
  at: Date,
  unitId: string | null = null,
): PriceChange<P> | null {
  const moments = new Set<number>();
  for (const price of prices) {
    if (price.productId !== productId || (price.unitId ?? null) !== unitId) continue;
    if (price.stationId !== null && price.stationId !== stationId) continue;
    if (price.effectiveAt > at) moments.add(price.effectiveAt.getTime());
    if (price.endsAt && price.endsAt > at) moments.add(price.endsAt.getTime());
  }
  const now = priceInForce(prices, productId, stationId, at, unitId);
  for (const moment of [...moments].sort((a, b) => a - b)) {
    const then = priceInForce(prices, productId, stationId, new Date(moment), unitId);
    if (then?.priceKobo !== now?.priceKobo) return { at: new Date(moment), price: then };
  }
  return null;
}

/** SET-12: the price that `price` replaced where it applies, for the history. Null when it was the first. */
export function replacedPrice<P extends PriceRecord>(prices: readonly P[], price: P): P | null {
  const before = new Date(price.effectiveAt.getTime() - 1);
  return priceInForce(prices, price.productId, price.stationId, before, price.unitId ?? null);
}
