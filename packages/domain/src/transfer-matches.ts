// RPT-09, BR-SHF-10 (P1.7, ADR 0026): transfers recorded at the stations against the bank's lines. A match only says
// that the money arrived. It never changes a shift's or a till's difference.

/** How many days a transfer may be before or after its line in the bank. */
export const MATCH_DAYS = 1;

export interface Matchable {
  id: string;
  /** The day in the calendar, in Lagos. */
  day: string;
  amountKobo: bigint;
}

export const daysApart = (a: string, b: string): number =>
  Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;

const daysAround = (day: string): string[] =>
  Array.from({ length: 2 * MATCH_DAYS + 1 }, (_, index) =>
    new Date(Date.parse(`${day}T00:00:00Z`) + (index - MATCH_DAYS) * 86_400_000)
      .toISOString()
      .slice(0, 10),
  );

export interface MatchCandidates {
  /** Exactly one fits on both sides: suggested, and a person confirms it. */
  suggested: { recordId: string; lineId: string }[];
  /** For each of the others that has any: what it may be. */
  linesFor: Map<string, string[]>;
  recordsFor: Map<string, string[]>;
}

/** RPT-09: the same amount within a day. Suggested only when neither side has another that fits. */
export function matchCandidates(
  records: readonly Matchable[],
  lines: readonly Matchable[],
): MatchCandidates {
  // By amount and day: many people pay the same round amount, so an amount alone finds thousands.
  const keyOf = (amountKobo: bigint, day: string) => `${amountKobo} ${day}`;
  const byKey = new Map<string, Matchable[]>();
  for (const line of lines) {
    const key = keyOf(line.amountKobo, line.day);
    const same = byKey.get(key);
    if (same) same.push(line);
    else byKey.set(key, [line]);
  }
  const linesFor = new Map<string, string[]>();
  const recordsFor = new Map<string, string[]>();
  for (const record of records) {
    const fits = daysAround(record.day).flatMap(
      (day) => byKey.get(keyOf(record.amountKobo, day)) ?? [],
    );
    if (fits.length === 0) continue;
    linesFor.set(
      record.id,
      fits.map((line) => line.id),
    );
    for (const line of fits) {
      const held = recordsFor.get(line.id);
      if (held) held.push(record.id);
      else recordsFor.set(line.id, [record.id]);
    }
  }
  const suggested: MatchCandidates['suggested'] = [];
  for (const [recordId, [lineId, ...others]] of linesFor)
    if (others.length === 0 && recordsFor.get(lineId!)!.length === 1)
      suggested.push({ recordId, lineId: lineId! });
  for (const { recordId, lineId } of suggested) {
    linesFor.delete(recordId);
    recordsFor.delete(lineId);
  }
  return { suggested, linesFor, recordsFor };
}
