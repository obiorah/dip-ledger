import { useEffect, useState } from 'react';
import { correctedTime, nextPriceChange } from '@dip-ledger/domain';
import type { FuelPrices } from './sync/local-sync';

/** Timers hold at most about 24.8 days; looking again daily is plenty. */
const LONGEST_WAIT_MS = 24 * 60 * 60 * 1000;

/** Server-corrected time, rendered again at the moment a price of this station changes (SET-10). */
export function usePriceClock(
  fuel: readonly FuelPrices[],
  stationId: string,
  clockOffsetMs: number | null,
  now: () => number = Date.now,
): Date {
  const [at, setAt] = useState(() => correctedTime(now(), clockOffsetMs));
  // Look again when the next change is due, and whenever prices or the clock's offset change.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      const current = correctedTime(now(), clockOffsetMs);
      setAt(current);
      const due = fuel
        .map((product) =>
          nextPriceChange(product.prices, product.productId, stationId, new Date(current)),
        )
        .flatMap((change) => (change ? [change.at.getTime()] : []));
      if (due.length === 0) return;
      timer = setTimeout(look, Math.min(Math.max(Math.min(...due) - current, 50), LONGEST_WAIT_MS));
    };
    look();
    return () => clearTimeout(timer);
  }, [fuel, stationId, clockOffsetMs, now]);
  return new Date(at);
}
