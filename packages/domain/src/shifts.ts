import { lineAmountKobo } from './money.js';
import { nextPriceChange, priceInForce, type PriceRecord } from './prices.js';
import { tradingDayBounds } from './trading-day.js';

// BR-SHF: the shift maths, shared by the app (a preview) and the API (the record). Quantities are
// thousandths of the product's unit, money is kobo, and nothing here touches a floating-point number.

/** BR-SHF-11: each sale rung up, or totals by payment method at close. */
export const SHIFT_MODES = ['per_transaction', 'totals'] as const;
export type ShiftMode = (typeof SHIFT_MODES)[number];

/** BR-SHF-05: an interim reading entered later than this after the price change is an estimate. */
export const LATE_READING_MS = 30 * 60_000;

/** BR-SHF-05: a stretch of a shift with one price for a product. */
export interface PriceSegment {
  from: Date;
  priceKobo: bigint;
}

/**
 * BR-SHF-05: the prices of a product during a shift, in order. The first runs from the opening. Null when
 * the product had no price at some point of the shift, so its sales have no value.
 */
export function priceSegments(
  prices: readonly PriceRecord[],
  productId: string,
  stationId: string,
  openedAt: Date,
  closedAt: Date,
): PriceSegment[] | null {
  const first = priceInForce(prices, productId, stationId, openedAt);
  if (!first) return null;
  const segments: PriceSegment[] = [{ from: openedAt, priceKobo: first.priceKobo }];
  for (;;) {
    const last = segments[segments.length - 1]!;
    const change = nextPriceChange(prices, productId, stationId, last.from);
    // A change at the very moment of closing has no sales after it.
    if (!change || change.at >= closedAt) return segments;
    if (!change.price) return null;
    segments.push({ from: change.at, priceKobo: change.price.priceKobo });
  }
}

/**
 * BR-SHF-05: what a nozzle's meter showed for the price change at `effectiveAt`, read at `readAt`. A wrong
 * one is corrected by entering another: the last one entered for a change counts.
 */
export interface InterimReading {
  effectiveAt: Date;
  readAt: Date;
  meter: bigint;
}

/** SHF-08: fuel dispensed to test the pump. What went back into the tank was not sold. */
export interface PumpTest {
  at: Date;
  returned: bigint;
}

/** SET-05: a new meter fitted during the shift. */
export interface MeterReset {
  at: Date;
  oldFinal: bigint;
  newStart: bigint;
}

export interface NozzleShift {
  nozzleId: string;
  opening: bigint;
  closing: bigint;
  segments: readonly PriceSegment[];
  interimReadings?: readonly InterimReading[];
  pumpTests?: readonly PumpTest[];
  meterResets?: readonly MeterReset[];
}

export type NozzleProblem =
  /** SHF-09: the meter went down with no reset to explain it. */
  | { code: 'METER_WENT_DOWN'; nozzleId: string }
  /** BR-SHF-05: a price change has no interim reading; the shift cannot close. */
  | { code: 'INTERIM_READING_MISSING'; nozzleId: string; effectiveAt: Date }
  /** More fuel went back to the tank than the meter counted. */
  | { code: 'TESTS_ABOVE_METER'; nozzleId: string };

export interface SegmentResult extends PriceSegment {
  /** What the meter counted, before pump tests. */
  metered: bigint;
  returned: bigint;
  /** BR-SHF-02. */
  sold: bigint;
  valueKobo: bigint;
  /** BR-SHF-05: the reading that starts this segment was entered late. */
  estimated: boolean;
}

export interface NozzleResult {
  nozzleId: string;
  segments: SegmentResult[];
  returned: bigint;
  sold: bigint;
  valueKobo: bigint;
}

/**
 * BR-SHF-02, BR-SHF-04: what one nozzle sold, by price. The meter decides where a pump test or a reset
 * falls: one made before the interim reading was taken passed through the meter before it.
 */
export function nozzleResult(
  shift: NozzleShift,
): { result: NozzleResult } | { problems: NozzleProblem[] } {
  const { nozzleId } = shift;
  const readings: InterimReading[] = [];
  const problems: NozzleProblem[] = [];
  for (const segment of shift.segments.slice(1)) {
    const reading = readingFor(shift.interimReadings ?? [], segment.from);
    if (reading) readings.push(reading);
    else problems.push({ code: 'INTERIM_READING_MISSING', nozzleId, effectiveAt: segment.from });
  }
  if (problems.length > 0) return { problems };

  const resets = [...(shift.meterResets ?? [])].sort((a, b) => a.at.getTime() - b.at.getTime());
  const tests = shift.pumpTests ?? [];
  const segments: SegmentResult[] = [];
  let from = shift.opening;
  let after = -Infinity;
  shift.segments.forEach((segment, index) => {
    const end = readings[index];
    const until = end ? end.readAt.getTime() : Infinity;
    const within = (at: Date) => at.getTime() > after && at.getTime() <= until;
    let metered = 0n;
    for (const reset of resets.filter(({ at }) => within(at))) {
      if (reset.oldFinal < from) problems.push({ code: 'METER_WENT_DOWN', nozzleId });
      metered += reset.oldFinal - from;
      from = reset.newStart;
    }
    const to = end ? end.meter : shift.closing;
    if (to < from) problems.push({ code: 'METER_WENT_DOWN', nozzleId });
    metered += to - from;
    const returned = sum(tests.filter(({ at }) => within(at)).map((test) => test.returned));
    if (returned > metered) problems.push({ code: 'TESTS_ABOVE_METER', nozzleId });
    const sold = metered - returned;
    const start = readings[index - 1];
    segments.push({
      ...segment,
      metered,
      returned,
      sold,
      valueKobo: lineAmountKobo(sold, segment.priceKobo),
      estimated: start !== undefined && isLateReading(start),
    });
    from = to;
    after = until;
  });
  // A meter that went down explains any test that then looks too large.
  const down = problems.find(({ code }) => code === 'METER_WENT_DOWN');
  if (down) return { problems: [down] };
  if (problems.length > 0) return { problems: [problems[0]!] };
  return {
    result: {
      nozzleId,
      segments,
      returned: sum(segments.map((segment) => segment.returned)),
      sold: sum(segments.map((segment) => segment.sold)),
      valueKobo: sum(segments.map((segment) => segment.valueKobo)),
    },
  };
}

/** BR-SHF-05: the reading that counts for the price change at `effectiveAt`. */
export function readingFor<T extends Pick<InterimReading, 'effectiveAt' | 'readAt'>>(
  readings: readonly T[],
  effectiveAt: Date,
): T | undefined {
  return readings
    .filter((reading) => reading.effectiveAt.getTime() === effectiveAt.getTime())
    .reduce<T | undefined>(
      (last, reading) => (last && last.readAt > reading.readAt ? last : reading),
      undefined,
    );
}

/** SHF-08: the pump tests that count. A mistake is taken back by an entry that reverses it (hard rule 4). */
export function standingTests<T extends { id: string; reversesId: string | null }>(
  entries: readonly T[],
): T[] {
  const reversed = new Set(entries.map((entry) => entry.reversesId));
  return entries.filter((entry) => entry.reversesId === null && !reversed.has(entry.id));
}

/** BR-SHF-05. */
export function isLateReading(reading: Pick<InterimReading, 'effectiveAt' | 'readAt'>): boolean {
  return reading.readAt.getTime() - reading.effectiveAt.getTime() > LATE_READING_MS;
}

/** BR-SHF-06: what was sold or spent without reaching the attendant's cash. */
export interface NonCash {
  cardKobo: bigint;
  transferKobo: bigint;
  /** Phase 2 (SHF-05). */
  accountKobo?: bigint;
  /** Phase 3. */
  fleetCardKobo?: bigint;
  /** Approved expenses paid from this shift's cash (EXP1-03). */
  pettyCashKobo?: bigint;
}

export interface ShiftTotals {
  nozzles: NozzleResult[];
  /** BR-SHF-04. */
  expectedSalesKobo: bigint;
  /** BR-SHF-06. Below zero when more was paid by card and transfer than the meters sold. */
  expectedCashKobo: bigint;
  /** BR-SHF-05: the shift is flagged "late price-change reading". */
  latePriceReading: boolean;
}

/** BR-SHF-04, BR-SHF-06: a shift's totals, or everything that stops it from closing. */
export function shiftTotals(
  nozzles: readonly NozzleShift[],
  nonCash: NonCash,
): { totals: ShiftTotals } | { problems: NozzleProblem[] } {
  const results: NozzleResult[] = [];
  const problems: NozzleProblem[] = [];
  for (const nozzle of nozzles) {
    const outcome = nozzleResult(nozzle);
    if ('problems' in outcome) problems.push(...outcome.problems);
    else results.push(outcome.result);
  }
  if (problems.length > 0) return { problems };
  const expectedSalesKobo = sum(results.map(({ valueKobo }) => valueKobo));
  return {
    totals: {
      nozzles: results,
      expectedSalesKobo,
      expectedCashKobo:
        expectedSalesKobo -
        nonCash.cardKobo -
        nonCash.transferKobo -
        (nonCash.accountKobo ?? 0n) -
        (nonCash.fleetCardKobo ?? 0n) -
        (nonCash.pettyCashKobo ?? 0n),
      latePriceReading: results.some(({ segments }) => segments.some((part) => part.estimated)),
    },
  };
}

/**
 * BR-SHF-06, BR-SHF-11: what was not paid in cash. Voided sales are left out by the caller. In totals mode
 * the attendant's totals take the place of the sales.
 */
export function nonCashFromSales(
  sales: readonly { method: string; amountKobo: bigint }[],
): Pick<NonCash, 'cardKobo' | 'transferKobo'> {
  const paidBy = (method: string) =>
    sum(sales.filter((sale) => sale.method === method).map(({ amountKobo }) => amountKobo));
  return { cardKobo: paidBy('card'), transferKobo: paidBy('transfer') };
}

/** BR-SHF-07: below zero is a shortage, above zero an overage. */
export function cashVarianceKobo(declaredKobo: bigint, expectedKobo: bigint): bigint {
  return declaredKobo - expectedKobo;
}

/** BR-SHF-08, as a tenant sets them. */
export interface VarianceThresholds {
  tier1Kobo: bigint;
  tier2Kobo: bigint;
}
export const DEFAULT_VARIANCE_THRESHOLDS: VarianceThresholds = {
  tier1Kobo: 1_000_00n,
  tier2Kobo: 10_000_00n,
};

/** BR-SHF-08: who must accept a variance: nobody, the station manager, or the owner. */
export type VarianceBand = 'automatic' | 'manager' | 'owner';

export function varianceBand(varianceKobo: bigint, limits: VarianceThresholds): VarianceBand {
  const size = varianceKobo < 0n ? -varianceKobo : varianceKobo;
  if (size <= limits.tier1Kobo) return 'automatic';
  return size <= limits.tier2Kobo ? 'manager' : 'owner';
}

const BAND_ORDER: readonly VarianceBand[] = ['automatic', 'manager', 'owner'];

/**
 * EXP1-03 (CTO, 1 Jan 2027): of two bands, the one that needs the more senior person. An expense approved
 * automatically after the count never lowers who must decide the count.
 */
export function stricterBand(one: string, other: string): VarianceBand {
  const rank = (band: string) => Math.max(0, BAND_ORDER.indexOf(band as VarianceBand));
  return BAND_ORDER[Math.max(rank(one), rank(other))]!;
}

/** BR-SHF-09: alert above this; a difference of exactly this much does not. */
export const CARD_DIFFERENCE_ALERT_KOBO = 500_00n;

/** BR-SHF-09: terminal totals minus card sales recorded, kept apart from the cash variance. */
export function cardDifference(
  terminalTotalsKobo: readonly bigint[],
  cardSalesKobo: bigint,
): { differenceKobo: bigint; alert: boolean } {
  const differenceKobo = sum(terminalTotalsKobo) - cardSalesKobo;
  const size = differenceKobo < 0n ? -differenceKobo : differenceKobo;
  return { differenceKobo, alert: size > CARD_DIFFERENCE_ALERT_KOBO };
}

/** SHF-13: one entry of a card terminal's end-of-day total. */
export interface TerminalTotal {
  label: string;
  totalKobo: bigint;
  enteredAt: Date;
}

/** SHF-13: the total that counts for each terminal: the last one entered. "POS 1" and "pos 1" are the same. */
export function standingTerminalTotals<T extends TerminalTotal>(entries: readonly T[]): T[] {
  const last = new Map<string, T>();
  for (const entry of [...entries].sort((a, b) => a.enteredAt.getTime() - b.enteredAt.getTime()))
    last.set(entry.label.trim().toLowerCase(), entry);
  return [...last.values()];
}

const terminalKey = (label: string) => label.trim().toLowerCase();

/** PRD-GAPS No. 10 (ADR 0038): the total a new one for this terminal would replace, or null for its first. */
export function terminalTotalToReplace<T extends TerminalTotal>(
  entries: readonly T[],
  label: string,
): T | null {
  return (
    standingTerminalTotals(entries).find(
      (entry) => terminalKey(entry.label) === terminalKey(label),
    ) ?? null
  );
}

/** One change of a terminal's total: what stood before, and the entry that replaced it. */
export interface TerminalChange<T extends TerminalTotal> {
  before: T;
  entry: T;
}

/**
 * PRD-GAPS No. 10 (ADR 0038): every change of a terminal's total, oldest first, so that a second total never makes a
 * difference disappear unseen. The same total entered again changes nothing and is none.
 */
export function terminalChanges<T extends TerminalTotal>(
  entries: readonly T[],
  label: string,
): TerminalChange<T>[] {
  const mine = entries
    .filter((entry) => terminalKey(entry.label) === terminalKey(label))
    .sort((a, b) => a.enteredAt.getTime() - b.enteredAt.getTime());
  return mine.flatMap((entry, index) => {
    const before = mine[index - 1];
    return before && before.totalKobo !== entry.totalKobo ? [{ before, entry }] : [];
  });
}

/** PRD-GAPS No. 10 (ADR 0038): once its trading day has ended, only an owner replaces a terminal's total. */
export function terminalTotalsSettled(tradingDay: string, dayStart: string, at: Date): boolean {
  return at.getTime() >= tradingDayBounds(tradingDay, dayStart).to.getTime();
}

/**
 * BR-SHF-09 (ADR 0007 item 9): which terminal totals a card difference comes from, so every report can say
 * so: a shift's own, or the day's.
 */
export type CardBasis = 'shift' | 'day';

/** BR-SHF-09: what the terminals say against the sales; no difference until a terminal's total is entered. */
export interface CardCheck {
  cardSalesKobo: bigint;
  differenceKobo: bigint | null;
  alert: boolean;
  /**
   * The totals used; null while none is entered. On a shift's report, 'day' with no difference means the
   * shift's card sales are checked in the day's totals.
   */
  basis: CardBasis | null;
}

export function cardCheck(
  terminals: readonly TerminalTotal[],
  cardSalesKobo: bigint,
  basis: CardBasis = 'shift',
): CardCheck {
  if (terminals.length === 0)
    return { cardSalesKobo, differenceKobo: null, alert: false, basis: null };
  const totals = terminals.map(({ totalKobo }) => totalKobo);
  return { cardSalesKobo, ...cardDifference(totals, cardSalesKobo), basis };
}

/**
 * BR-SHF-09 (ADR 0007 item 9): whether a shift's card sales went through the day's terminals: it has no
 * totals of its own, or one of its own terminals also has a day total.
 * TODO(PRD-GAP): a card sale doesn't record its terminal, so a shift that used a day terminal and another
 * one of its own is counted whole in the day's check. Should a card sale name its terminal?
 */
export function onDayTerminals(
  dayTerminals: readonly TerminalTotal[],
  shiftTerminals: readonly TerminalTotal[],
): boolean {
  if (shiftTerminals.length === 0) return true;
  const day = new Set(dayTerminals.map(({ label }) => terminalKey(label)));
  return shiftTerminals.some(({ label }) => day.has(terminalKey(label)));
}

/**
 * BR-SHF-09 for one shift's report (ADR 0007 item 9): its own terminal totals give its own difference,
 * shown on its report only. Without them, the day's totals check its card sales, and the report says so.
 */
export function shiftCardCheck(
  own: readonly TerminalTotal[],
  dayTerminals: readonly TerminalTotal[],
  cardSalesKobo: bigint,
): CardCheck {
  if (own.length === 0 && dayTerminals.length > 0)
    return { cardSalesKobo, differenceKobo: null, alert: false, basis: 'day' };
  return cardCheck(own, cardSalesKobo, 'shift');
}

/**
 * BR-SHF-09 at day close (ADR 0007 item 9): shift and day totals are never added together. A terminal's
 * day total is the figure of record for that terminal and day: the day's difference is the sum of the day
 * totals less the card sales of the day's closed shifts on those terminals (onDayTerminals).
 */
export function dayCardCheck(
  terminals: readonly TerminalTotal[],
  shifts: readonly { cardKobo: bigint; terminals: readonly TerminalTotal[] }[],
): CardCheck {
  const onDay = shifts.filter((shift) => onDayTerminals(terminals, shift.terminals));
  return cardCheck(terminals, sum(onDay.map(({ cardKobo }) => cardKobo)), 'day');
}

/** A closed shift or a counted shop till: its card sales, and the standing totals entered for it. */
export interface CardUnit<T extends TerminalTotal = TerminalTotal> {
  cardKobo: bigint;
  terminals: readonly T[];
}

/** BR-SHF-09 for a station's day, its forecourt and its shop together. */
export interface DayCards<T extends TerminalTotal = TerminalTotal> {
  /** Checked for the whole day, with the totals it used: the day's own, and those of shared terminals. */
  day: CardCheck & { terminals: T[] };
  /** One for each shift and each till, in the order given. On a till, basis 'shift' means its own totals. */
  shifts: CardCheck[];
  tills: CardCheck[];
  /** Null until a terminal's total is entered: not recorded, never 0. */
  differenceKobo: bigint | null;
  checkedKobo: bigint;
  /** Card sales no total checks yet. */
  uncheckedKobo: bigint;
}

/**
 * BR-SHF-09, PRD-GAPS No. 112 (ADR 0038): what every terminal of a station's day is checked against. No card sale counts
 * twice, and no difference shows in two places for a terminal that the forecourt and the shop shared.
 *
 * - A terminal named by a shift and by a till ran at both at once, so its total can't be split. It is checked for the
 *   whole day, against the last total entered for it, or the day's own total when a manager entered one.
 * - Every shift or till that used such a terminal, or one with a day total, is checked there whole: its other terminals
 *   come along, as a card sale does not name its terminal.
 * - A till without a total is "not entered". It is never taken to be in the day's totals, as a shift without one is
 *   (ADR 0007 item 9): a phone from before this may have sent it.
 * TODO(PRD-GAP): two shop tills that shared a terminal are each checked by their own total, as two shifts are. If they were
 * open at once, a manager enters the terminal's total for the day.
 */
export function dayCards<T extends TerminalTotal>(
  dayTerminals: readonly T[],
  shifts: readonly CardUnit<T>[],
  tills: readonly CardUnit<T>[],
): DayCards<T> {
  const keysOf = (terminals: readonly T[]) => terminals.map(({ label }) => terminalKey(label));
  const atShifts = new Set(shifts.flatMap(({ terminals }) => keysOf(terminals)));
  const shared = new Set(
    tills.flatMap(({ terminals }) => keysOf(terminals)).filter((key) => atShifts.has(key)),
  );
  const ownDay = new Set(keysOf(dayTerminals));
  const whole = [
    ...dayTerminals,
    ...standingTerminalTotals(
      [...shifts, ...tills]
        .flatMap(({ terminals }) => terminals)
        .filter(({ label }) => shared.has(terminalKey(label)) && !ownDay.has(terminalKey(label))),
    ),
  ];
  const wholeKeys = new Set(keysOf(whole));
  const names = (unit: CardUnit<T>, keys: ReadonlySet<string>) =>
    keysOf(unit.terminals).some((key) => keys.has(key));
  const pooled = [
    ...shifts.filter((unit) => onDayTerminals(whole, unit.terminals)),
    ...tills.filter((unit) => names(unit, wholeKeys)),
  ];
  const terminals = [
    ...whole,
    ...(whole.length === 0
      ? []
      : pooled
          .flatMap((unit) => unit.terminals)
          .filter(({ label }) => !wholeKeys.has(terminalKey(label)))),
  ];
  const day = cardCheck(terminals, sum(pooled.map(({ cardKobo }) => cardKobo)), 'day');
  const inDay = (cardSalesKobo: bigint): CardCheck => ({
    cardSalesKobo,
    differenceKobo: null,
    alert: false,
    basis: 'day',
  });

  let differenceKobo = day.differenceKobo;
  let checkedKobo = day.differenceKobo === null ? 0n : day.cardSalesKobo;
  for (const unit of [...shifts, ...tills]) {
    if (unit.terminals.length === 0 || (whole.length > 0 && pooled.includes(unit))) continue;
    const own = cardCheck(unit.terminals, unit.cardKobo);
    differenceKobo = (differenceKobo ?? 0n) + own.differenceKobo!;
    checkedKobo += unit.cardKobo;
  }
  return {
    day: { ...day, terminals },
    shifts: shifts.map((unit) =>
      names(unit, shared)
        ? inDay(unit.cardKobo)
        : shiftCardCheck(unit.terminals, whole, unit.cardKobo),
    ),
    tills: tills.map((unit) =>
      names(unit, wholeKeys) ? inDay(unit.cardKobo) : cardCheck(unit.terminals, unit.cardKobo),
    ),
    differenceKobo,
    checkedKobo,
    uncheckedKobo: sum([...shifts, ...tills].map(({ cardKobo }) => cardKobo)) - checkedKobo,
  };
}

/** SHF-10: the notes counted one by one; coins are entered as an amount. */
export const NOTES_NAIRA = [1000, 500, 200, 100, 50, 20, 10, 5] as const;

export function countedCashKobo(
  notes: Readonly<Partial<Record<(typeof NOTES_NAIRA)[number], number>>>,
  coinsKobo: bigint,
): bigint {
  return NOTES_NAIRA.reduce(
    (total, note) => total + BigInt(note) * 100n * BigInt(notes[note] ?? 0),
    coinsKobo,
  );
}

/** SHF-14: open longer than this raises an alert. */
export const LONG_SHIFT_MS = 16 * 3_600_000;

/**
 * SHF-14: the same attendant with shortages on 3 of their last 7 shifts, newest first. A shortage the
 * tenant's tier 1 closes by itself (BR-SHF-08) does not count (CTO decision, 20 Dec 2026).
 */
export function hasRepeatedShortages(variancesKobo: readonly bigint[], tier1Kobo: bigint): boolean {
  return variancesKobo.slice(0, 7).filter((variance) => variance < -tier1Kobo).length >= 3;
}

/** SHF-06: the attendant may void their own sale this long after entering it, while the shift is open. */
export const ATTENDANT_VOID_MS = 2 * 60_000;

function sum(values: readonly bigint[]): bigint {
  return values.reduce((total, value) => total + value, 0n);
}
