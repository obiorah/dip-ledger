import { describe, expect, it } from 'vitest';
import { lineAmountKobo, quantityForAmount } from './money.js';
import type { PriceRecord } from './prices.js';
import { SHIFT_EXAMPLES, workShiftExample } from './shift-examples.js';
import {
  cardCheck,
  cardDifference,
  countedCashKobo,
  dayCardCheck,
  shiftCardCheck,
  hasRepeatedShortages,
  nozzleResult,
  priceSegments,
  readingFor,
  shiftTotals,
  standingTerminalTotals,
  terminalChanges,
  terminalTotalsSettled,
  terminalTotalToReplace,
  standingTests,
  stricterBand,
} from './shifts.js';

describe('shift maths (BR-SHF)', () => {
  it('SHF-16 has at least 30 worked examples, each with its own name', () => {
    expect(new Set(SHIFT_EXAMPLES.map(({ name }) => name)).size).toBe(SHIFT_EXAMPLES.length);
    expect(SHIFT_EXAMPLES.length).toBeGreaterThanOrEqual(30);
  });

  it('BR-SHF-05 counts the last reading entered for a price change', () => {
    const change = new Date('2026-12-28T08:00:00Z');
    const reading = (readAt: string, meter: bigint, effectiveAt = change) => ({
      effectiveAt,
      readAt: new Date(readAt),
      meter,
    });
    const right = reading('2026-12-28T08:12:00Z', 2n);
    const readings = [
      right,
      reading('2026-12-28T08:10:00Z', 1n),
      reading('2026-12-28T09:05:00Z', 3n, new Date('2026-12-28T09:00:00Z')),
    ];
    expect(readingFor(readings, change)).toBe(right);
    expect(readingFor(readings, new Date('2026-12-28T10:00:00Z'))).toBeUndefined();
  });

  it('SHF-08 leaves out a pump test that was taken back, and the entry that did it', () => {
    const stands = { id: 'a', reversesId: null };
    expect(
      standingTests([stands, { id: 'b', reversesId: null }, { id: 'c', reversesId: 'b' }]),
    ).toEqual([stands]);
  });

  it.each(SHIFT_EXAMPLES)('SHF-16 worked example: $name', (example) => {
    const { actual, expected } = workShiftExample(example);
    expect(actual).toEqual(expected);
  });

  const at = (iso: string) => new Date(iso);
  const price = (priceKobo: bigint, effectiveAt: string, more: Partial<PriceRecord> = {}) => ({
    productId: 'PMS',
    stationId: null,
    priceKobo,
    effectiveAt: at(effectiveAt),
    ...more,
  });
  const segments = (prices: PriceRecord[], closed = '2026-12-28T13:00:00Z') =>
    priceSegments(prices, 'PMS', 'ikeja', at('2026-12-28T05:00:00Z'), at(closed));

  it('BR-SHF-05 splits a shift at each price change, station prices and their ends included', () => {
    const prices = [
      price(86_500n, '2026-12-01T05:00:00Z'),
      price(87_000n, '2026-12-28T08:00:00Z', {
        stationId: 'ikeja',
        endsAt: at('2026-12-28T10:00:00Z'),
      }),
      price(99_900n, '2026-12-28T09:00:00Z', { stationId: 'lekki' }),
    ];
    expect(segments(prices)).toEqual([
      { from: at('2026-12-28T05:00:00Z'), priceKobo: 86_500n },
      { from: at('2026-12-28T08:00:00Z'), priceKobo: 87_000n },
      { from: at('2026-12-28T10:00:00Z'), priceKobo: 86_500n },
    ]);
    // A change at the moment of closing, or after it, is the next shift's.
    expect(segments(prices, '2026-12-28T08:00:00Z')).toHaveLength(1);
  });

  it('BR-SHF-04 has no value to give when the product had no price', () => {
    expect(segments([])).toBeNull();
    expect(segments([price(86_500n, '2026-12-28T08:00:00Z')])).toBeNull();
  });

  it('SHF-09 names every nozzle that stops the shift from closing', () => {
    const now = at('2026-12-28T05:00:00Z');
    const later = at('2026-12-28T08:00:00Z');
    const one = { from: now, priceKobo: 86_500n };
    const nozzle = { opening: 1_000_000n, closing: 1_500_000n, segments: [one] };
    expect(
      shiftTotals(
        [
          { ...nozzle, nozzleId: 'a', closing: 999_990n },
          { ...nozzle, nozzleId: 'b' },
          { ...nozzle, nozzleId: 'c', segments: [one, { from: later, priceKobo: 90_000n }] },
        ],
        { cardKobo: 0n, transferKobo: 0n },
      ),
    ).toEqual({
      problems: [
        { code: 'METER_WENT_DOWN', nozzleId: 'a' },
        { code: 'INTERIM_READING_MISSING', nozzleId: 'c', effectiveAt: later },
      ],
    });
  });

  it('SHF-15 gives what the report shows for each price', () => {
    const from = at('2026-12-28T05:00:00Z');
    const outcome = nozzleResult({
      nozzleId: 'a',
      opening: 1_000_000n,
      closing: 1_520_000n,
      segments: [{ from, priceKobo: 86_500n }],
      pumpTests: [{ at: at('2026-12-28T06:00:00Z'), returned: 20_000n }],
    });
    const part = { returned: 20_000n, sold: 500_000n, valueKobo: 43_250_000n };
    expect(outcome).toEqual({
      result: {
        nozzleId: 'a',
        ...part,
        segments: [{ from, priceKobo: 86_500n, metered: 520_000n, ...part, estimated: false }],
      },
    });
  });

  it('BR-SHF-09 compares terminal totals with card sales, and alerts above ₦500', () => {
    expect(cardDifference([60_000_00n, 40_000_00n], 100_000_00n)).toEqual({
      differenceKobo: 0n,
      alert: false,
    });
    expect(cardDifference([100_500_00n], 100_000_00n).alert).toBe(false);
    expect(cardDifference([100_500_01n], 100_000_00n).alert).toBe(true);
    expect(cardDifference([], 500_01n)).toEqual({ differenceKobo: -500_01n, alert: true });
  });

  it('SHF-13 counts the last total entered for each terminal, whatever its capitals', () => {
    const entry = (label: string, totalKobo: bigint, minute: string) => ({
      label,
      totalKobo,
      enteredAt: at(`2026-12-28T17:${minute}:00Z`),
    });
    const right = entry('pos 1 ', 9_000_00n, '10');
    const other = entry('POS 2', 1_000_00n, '05');
    expect(standingTerminalTotals([right, entry('POS 1', 90_00n, '00'), other])).toEqual([
      right,
      other,
    ]);
  });

  it('SHF-13 finds each change of a terminal’s total, and when its day has ended (PRD-GAPS 10)', () => {
    const entry = (label: string, totalKobo: bigint, minute: string) => ({
      label,
      totalKobo,
      enteredAt: at(`2026-12-28T17:${minute}:00Z`),
    });
    const [first, same, second, back] = [
      entry('POS 1', 90_00n, '00'),
      entry('pos 1', 90_00n, '05'),
      entry(' pos 1 ', 95_00n, '10'),
      entry('POS 1', 90_00n, '15'),
    ];
    const entries = [back!, second!, entry('POS 2', 1n, '07'), same!, first!];
    expect(terminalTotalToReplace(entries, 'Pos 1')).toBe(back);
    expect(terminalTotalToReplace(entries, 'POS 3')).toBeNull();
    // Back at the first total, both changes still show.
    expect(terminalChanges(entries, 'POS 1')).toEqual([
      { before: same, entry: second },
      { before: second, entry: back },
    ]);
    expect(terminalChanges(entries, 'POS 2')).toEqual([]);
    expect(terminalTotalsSettled('2026-12-28', '06:00', at('2026-12-29T04:59:59Z'))).toBe(false);
    expect(terminalTotalsSettled('2026-12-28', '06:00', at('2026-12-29T05:00:00Z'))).toBe(true);
  });

  it('BR-SHF-09 gives no difference until a terminal total is entered', () => {
    expect(cardCheck([], 100_00n)).toEqual({
      cardSalesKobo: 100_00n,
      differenceKobo: null,
      alert: false,
      basis: null,
    });
  });

  const terminal = (totalKobo: bigint, label = 'POS 1') => ({
    label,
    totalKobo,
    enteredAt: at('2026-12-28T17:00:00Z'),
  });

  it('BR-SHF-09 the day total is the figure of record; shift and day totals are never added (ADR 0007)', () => {
    // Shift 3 also entered POS 1 for itself: its sales still count in the day's POS 1 total, once.
    expect(
      dayCardCheck(
        [terminal(79_000_00n)],
        [
          { cardKobo: 10_000_00n, terminals: [] },
          { cardKobo: 20_000_00n, terminals: [] },
          { cardKobo: 50_000_00n, terminals: [terminal(50_000_00n, ' pos 1 ')] },
        ],
      ),
    ).toEqual({ cardSalesKobo: 80_000_00n, differenceKobo: -1_000_00n, alert: true, basis: 'day' });
  });

  it('BR-SHF-09 a shift that used only terminals of its own is left out of the day', () => {
    expect(
      dayCardCheck(
        [terminal(30_000_00n)],
        [
          { cardKobo: 30_000_00n, terminals: [] },
          { cardKobo: 50_000_00n, terminals: [terminal(50_000_00n, 'POS 2')] },
        ],
      ),
    ).toMatchObject({ cardSalesKobo: 30_000_00n, differenceKobo: 0n, basis: 'day' });
  });

  it('BR-SHF-09 a shift report says which totals it used (ADR 0007)', () => {
    const day = [terminal(80_000_00n)];
    expect(shiftCardCheck([terminal(49_000_00n)], day, 50_000_00n)).toEqual({
      cardSalesKobo: 50_000_00n,
      differenceKobo: -1_000_00n,
      alert: true,
      basis: 'shift',
    });
    expect(shiftCardCheck([], day, 50_000_00n)).toEqual({
      cardSalesKobo: 50_000_00n,
      differenceKobo: null,
      alert: false,
      basis: 'day',
    });
    expect(shiftCardCheck([], [], 50_000_00n)).toMatchObject({ differenceKobo: null, basis: null });
  });

  it('SHF-10 adds up a count of notes and coins', () => {
    expect(countedCashKobo({ 1000: 12, 500: 3, 200: 4, 50: 1, 5: 2 }, 30_50n)).toBe(14_390_50n);
    expect(countedCashKobo({}, 0n)).toBe(0n);
  });

  it('SHF-10 counts every note: ₦1,000, ₦500, ₦200, ₦100, ₦50, ₦20, ₦10 and ₦5', () => {
    const each = { 1000: 1, 500: 1, 200: 1, 100: 1, 50: 1, 20: 1, 10: 1, 5: 1 };
    expect(countedCashKobo(each, 0n)).toBe(1_885_00n);
  });

  it('SHF-14 finds 3 shortages in the last 7 shifts', () => {
    expect(hasRepeatedShortages([-101n, 0n, -500n, 900n, 0n, 0n, -200n], 100n)).toBe(true);
    expect(hasRepeatedShortages([-101n, 0n, -500n, 900n, 0n, 0n, 200n, -200n], 100n)).toBe(false);
    expect(hasRepeatedShortages([-101n, -500n], 100n)).toBe(false);
    // Exactly tier 1 still closes by itself.
    expect(hasRepeatedShortages([-101n, -100n, -500n, -99n], 100n)).toBe(false);
  });

  it('SHF-03 works out litres from the amount paid, rounded once', () => {
    expect(quantityForAmount(5_000_00n, 865_00n)).toBe(5_780n);
    expect(quantityForAmount(865_00n, 865_00n)).toBe(1_000n);
    expect(lineAmountKobo(quantityForAmount(4_325_00n, 865_00n), 865_00n)).toBe(4_325_00n);
    expect(() => quantityForAmount(1n, 0n)).toThrow(RangeError);
  });
});

describe('stricterBand (EXP1-03, CTO 1 Jan 2027)', () => {
  it('EXP1-03 the stricter of two bands decides who decides the count', () => {
    expect(stricterBand('owner', 'automatic')).toBe('owner');
    expect(stricterBand('automatic', 'manager')).toBe('manager');
    expect(stricterBand('manager', 'owner')).toBe('owner');
    expect(stricterBand('automatic', 'automatic')).toBe('automatic');
  });
});
