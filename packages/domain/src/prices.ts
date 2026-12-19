// BR-PRC-01, BR-PRC-02: which price is in force.

/** One price as it was set. Prices are never edited: a change is another one with a later effective time. */
export interface PriceRecord {
  productId: string;
  /** The station it is for, or null for the whole company. */
  stationId: string | null;
  priceKobo: bigint;
  /** May be in the future (BR-PRC-02). */
  effectiveAt: Date;
  setBy: string;
  setAt: Date;
}

/**
 * BR-PRC-01: the price of a product at a station at an instant: the latest one already effective for
 * the station, or for the company when the station has none. Null when neither has a price yet.
 *
 * BR-PRC-02: on a device, pass `new Date(correctedTime(Date.now(), offset))` (clock.ts), never the device
 * clock as it is. A future price downloaded earlier then takes effect on time, offline too.
 *
 * TODO(PRD-GAP): BR-PRC-01 does not say which of two prices for the same product, scope and effective
 * time wins. Meanwhile the one set last.
 * TODO(PRD-GAP): it gives no way to end a station's own price, so a later company price never reaches a
 * station that once had one. Meanwhile exactly that: station beats company, however old.
 */
export function priceInForce<P extends PriceRecord>(
  prices: readonly P[],
  productId: string,
  stationId: string,
  at: Date,
): P | null {
  let best: P | null = null;
  for (const price of prices) {
    if (price.productId !== productId || price.effectiveAt > at) continue;
    if (price.stationId !== null && price.stationId !== stationId) continue;
    if (!best || beats(price, best)) best = price;
  }
  return best;
}

function beats(a: PriceRecord, b: PriceRecord): boolean {
  if ((a.stationId === null) !== (b.stationId === null)) return a.stationId !== null;
  const later = a.effectiveAt.getTime() - b.effectiveAt.getTime();
  return later !== 0 ? later > 0 : a.setAt > b.setAt;
}
