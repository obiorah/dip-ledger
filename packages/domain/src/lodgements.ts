// RPT-09 (P1.7, ADR 0025): the cash taken to the bank against the cash there was to take. What a day has to lodge is
// cashToLodge (cash-to-lodge.ts); this only sets the lodgements beside it.

/**
 * A lodgement shared over the trading days it is for: the oldest first, each up to what it still has to lodge, and
 * what is left on the last one, which is then over. The shares always add up to the amount.
 * TODO(PRD-GAP): RPT-09 does not say how one lodgement for several days counts in each day's difference.
 */
export function splitLodgement(
  amountKobo: bigint,
  days: readonly { day: string; toLodgeKobo: bigint; lodgedKobo: bigint }[],
): { day: string; amountKobo: bigint }[] {
  let left = amountKobo;
  return [...days]
    .sort((a, b) => a.day.localeCompare(b.day))
    .map(({ day, toLodgeKobo, lodgedKobo }, i, all) => {
      const open = toLodgeKobo > lodgedKobo ? toLodgeKobo - lodgedKobo : 0n;
      const share = i === all.length - 1 ? left : open < left ? open : left;
      left -= share;
      return { day, amountKobo: share };
    });
}

export interface LodgementLine {
  /** Lodged less what there was to lodge: below zero is still to lodge, above is over-lodged. */
  differenceKobo: bigint;
  /** The differences so far, from the first day shown. */
  runningKobo: bigint;
}

/**
 * RPT-09: each day's difference and the running total, in the order given (one station, oldest day first). A day
 * with nothing counted (null) has nothing to lodge.
 * TODO(PRD-GAP): the running total starts at the first day shown, not at the business's first day, which may be
 * from before anybody recorded lodgements.
 */
export function lodgementLines<T extends { toLodgeKobo: bigint | null; lodgedKobo: bigint }>(
  days: readonly T[],
): (T & LodgementLine)[] {
  let runningKobo = 0n;
  return days.map((day) => {
    const differenceKobo = day.lodgedKobo - (day.toLodgeKobo ?? 0n);
    runningKobo += differenceKobo;
    return { ...day, differenceKobo, runningKobo };
  });
}
