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
  /** The differences from the station's start day on; null before it. */
  runningKobo: bigint | null;
}

/**
 * RPT-09: the day a station's running total starts: the first day any lodgement is for, or the later day the owner
 * set. Before the first lodgement nobody recorded any, so all its cash would look missing. Null while neither is known.
 */
export function runningStart(firstLodged: string | null, set: string | null): string | null {
  if (firstLodged === null || set === null) return firstLodged ?? set;
  return set > firstLodged ? set : firstLodged;
}

/**
 * RPT-09: each day's difference and the running total, in the order given (one station, oldest day first). A day
 * with nothing counted (null) has nothing to lodge. The total goes on from `broughtForwardKobo`, and starts on
 * `startDay`.
 */
export function lodgementLines<
  T extends { tradingDay: string; toLodgeKobo: bigint | null; lodgedKobo: bigint },
>(
  days: readonly T[],
  running: { startDay: string | null; broughtForwardKobo: bigint },
): (T & LodgementLine)[] {
  let total = running.broughtForwardKobo;
  return days.map((day) => {
    const differenceKobo = day.lodgedKobo - (day.toLodgeKobo ?? 0n);
    if (running.startDay === null || day.tradingDay < running.startDay)
      return { ...day, differenceKobo, runningKobo: null };
    total += differenceKobo;
    return { ...day, differenceKobo, runningKobo: total };
  });
}
