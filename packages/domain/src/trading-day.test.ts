import { describe, expect, it } from 'vitest';
import {
  changeDayStart,
  dayStartForPhones,
  DEFAULT_TRADING_DAY_START,
  nextDayStart,
  tradingDayBounds,
  tradingDayOf,
} from './trading-day.js';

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

describe('a new day start (PLT-14)', () => {
  // Saturday 2 January 2027, 10:00 in Lagos.
  const now = new Date('2027-01-02T09:00:00.000Z');
  const lagos = (text: string) => new Date(`${text}:00.000+01:00`);

  it.each([
    ['later', '08:00', 26],
    ['earlier', '04:00', 22],
  ])(
    'PLT-14 a %s start counts from the next trading day, and today keeps its own',
    (_, start, hours) => {
      const starts = changeDayStart('06:00', start, now);
      expect(nextDayStart(starts, now)).toEqual({ from: '2027-01-03', start });
      const today = tradingDayBounds('2027-01-02', starts);
      expect(today.from).toEqual(lagos('2027-01-02T06:00'));
      expect(today.to).toEqual(lagos(`2027-01-03T${start}`));
      expect((today.to.getTime() - today.from.getTime()) / 3_600_000).toBe(hours);
      expect(tradingDayOf(new Date(today.to.getTime() - 1), starts)).toBe('2027-01-02');
      expect(tradingDayOf(today.to, starts)).toBe('2027-01-03');
    },
  );

  it('PLT-14 no moment before the change moves to another day', () => {
    const starts = changeDayStart(
      changeDayStart('06:00', '08:00', now),
      '23:30',
      lagos('2027-02-10T12:00'),
    );
    for (let at = lagos('2026-12-30T00:00').getTime(); at < now.getTime(); at += 1_800_000)
      expect(tradingDayOf(new Date(at), starts)).toBe(tradingDayOf(new Date(at), '06:00'));
    expect(tradingDayBounds('2026-12-31', starts)).toEqual(tradingDayBounds('2026-12-31', '06:00'));
    expect(tradingDayBounds('2027-01-20', starts)).toEqual(tradingDayBounds('2027-01-20', '08:00'));
    expect(tradingDayBounds('2027-02-20', starts)).toEqual(tradingDayBounds('2027-02-20', '23:30'));
  });

  it('PLT-14 a change that has not begun is replaced, and today’s start takes it back', () => {
    const once = changeDayStart('06:00:00', '08:00', now);
    expect(changeDayStart(once, '05:00', now)).toEqual([
      { from: null, start: '06:00:00' },
      { from: '2027-01-03', start: '05:00' },
    ]);
    expect(changeDayStart(once, '06:00', now)).toBe('06:00:00');
    expect(nextDayStart(once, lagos('2027-01-03T08:00'))).toBeNull();
  });

  it.each(['04:00', '08:00'])(
    'PLT-14 a phone with one start names the same day as the server: %s',
    (start) => {
      const starts = changeDayStart('06:00', start, now);
      for (let at = now.getTime(); at < now.getTime() + 3 * 86_400_000; at += 600_000) {
        const moment = new Date(at);
        expect(tradingDayOf(moment, dayStartForPhones(starts, moment).start)).toBe(
          tradingDayOf(moment, starts),
        );
      }
      expect(dayStartForPhones(starts, now).changesAt).toEqual(
        lagos(start === '04:00' ? '2027-01-03T04:00' : '2027-01-03T06:00'),
      );
      expect(dayStartForPhones('06:00', now)).toEqual({ start: '06:00', changesAt: null });
    },
  );
});
