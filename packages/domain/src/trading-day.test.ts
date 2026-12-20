import { describe, expect, it } from 'vitest';
import { DEFAULT_TRADING_DAY_START, tradingDayBounds, tradingDayOf } from './trading-day.js';

describe('trading day (BR-NUM-04)', () => {
  it.each([
    ['the start itself', '2026-12-19T05:00:00.000Z', '06:00', '2026-12-19'],
    ['a millisecond before it', '2026-12-19T04:59:59.999Z', '06:00', '2026-12-18'],
    ['a night shift at 02:00 Lagos', '2026-12-20T01:00:00.000Z', '06:00', '2026-12-19'],
    ['over the new year', '2027-01-01T03:30:00.000Z', '06:00', '2026-12-31'],
    ['a midnight start, 00:00 Lagos', '2026-12-18T23:00:00.000Z', '00:00', '2026-12-19'],
    ['the database form of the setting', '2026-12-19T06:30:00.000Z', '07:30:00', '2026-12-19'],
  ])('BR-NUM-04 puts a record in its trading day: %s', (_name, at, dayStart, day) => {
    expect(tradingDayOf(new Date(at), dayStart)).toBe(day);
  });

  it('BR-NUM-04 runs from the day start to the same time next day', () => {
    const { from, to } = tradingDayBounds('2026-12-31', DEFAULT_TRADING_DAY_START);
    expect(from.toISOString()).toBe('2026-12-31T05:00:00.000Z');
    expect(to.toISOString()).toBe('2027-01-01T05:00:00.000Z');
    expect(tradingDayOf(from, DEFAULT_TRADING_DAY_START)).toBe('2026-12-31');
    expect(tradingDayOf(new Date(to.getTime() - 1), DEFAULT_TRADING_DAY_START)).toBe('2026-12-31');
    expect(tradingDayOf(to, DEFAULT_TRADING_DAY_START)).toBe('2027-01-01');
  });

  it('BR-NUM-04 reads the start as Postgres and PowerSync write it', () => {
    const at = new Date('2026-12-20T04:59:00.000Z');
    expect(tradingDayOf(at, '06:00:00')).toBe('2026-12-19');
    expect(tradingDayOf(at, '06:00:00.000000')).toBe('2026-12-19');
    expect(() => tradingDayOf(at, '06:00:00.000001')).toThrow(RangeError);
  });

  it('BR-NUM-04 refuses a setting or a date that is not one', () => {
    expect(() => tradingDayOf(new Date(), '25:00')).toThrow(RangeError);
    expect(() => tradingDayOf(new Date(), '6am')).toThrow(RangeError);
    expect(() => tradingDayBounds('2026-02-30', '06:00')).toThrow(RangeError);
    expect(() => tradingDayBounds('today', '06:00')).toThrow(RangeError);
  });
});
