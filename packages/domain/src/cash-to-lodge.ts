// RPT-13, RPT-09 (P1.7, CTO 1 Jan 2027): the cash a station takes to the bank for a trading day.

/** One count's cash: a shift's latest count, or a mart till's. */
export interface CountedCash {
  /** The cash counted in the drawer, after any expense paid from it. */
  declaredCashKobo: bigint;
  /** BR-MRT-04: a mart till starts with a float that stays at the station. A shift has none. */
  openingFloatKobo?: bigint;
  /** POS-12: a forecourt till's cash is already inside its shift's count, so it adds nothing here. */
  insideShift?: boolean;
}

export interface CashToLodge {
  /** The cash declared at the day's shifts and mart tills, without the tills' opening floats. */
  declaredKobo: bigint;
  /** Approved expenses paid from that cash, out of the drawer before it was counted: shown, not taken off. */
  cashExpensesPaidKobo: bigint;
  /** Drawers counted, shifts and mart tills: with none, the amounts are not recorded, which is not 0. */
  counted: number;
  /** What goes to the bank. */
  toLodgeKobo: bigint;
}

// TODO(PRD-GAP): RPT-09 reads "declared cash minus cash expenses". The cash is counted after the expenses were
// paid out (BR-SHF-06 and BR-MRT-04 take them off the expected cash), so taking them off again would count them
// twice. Meanwhile (CTO, 1 Jan 2027): three lines, with the expenses shown and not taken off.
export function cashToLodge(
  counts: readonly CountedCash[],
  approvedCashExpensesKobo: readonly bigint[],
): CashToLodge {
  let declaredKobo = 0n;
  let counted = 0;
  for (const count of counts) {
    if (count.insideShift) continue;
    counted += 1;
    declaredKobo += count.declaredCashKobo - (count.openingFloatKobo ?? 0n);
  }
  const cashExpensesPaidKobo = approvedCashExpensesKobo.reduce((all, each) => all + each, 0n);
  return { declaredKobo, cashExpensesPaidKobo, counted, toLodgeKobo: declaredKobo };
}
