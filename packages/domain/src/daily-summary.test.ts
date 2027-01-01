import { describe, expect, it } from 'vitest';
import { dueSummary, lastSummaryRun, nextSummaryRun, summaryRunOn } from './daily-summary.js';

// Lagos is UTC+1.
const at = (text: string) => new Date(`${text}:00+01:00`);

describe('NOT-04 when the daily summary is sent and what it covers', () => {
  it('NOT-04 in the evening it covers the day so far; within 3 hours after the day started, the day that ended', () => {
    const covers = (time: string) => {
      const { tradingDay, whole } = summaryRunOn('2027-01-06', time, '06:00');
      return [tradingDay, whole];
    };
    expect(covers('22:00')).toEqual(['2027-01-06', false]);
    expect(covers('06:00')).toEqual(['2027-01-05', true]);
    expect(covers('06:30')).toEqual(['2027-01-05', true]);
    expect(covers('09:00')).toEqual(['2027-01-05', true]);
    expect(covers('09:01')).toEqual(['2027-01-06', false]);
    // After midnight the trading day of the 5th still runs.
    expect(covers('02:00')).toEqual(['2027-01-05', false]);
    expect(covers('05:59')).toEqual(['2027-01-05', false]);
  });

  it('NOT-04 follows the business’s own start of the trading day', () => {
    expect(summaryRunOn('2027-01-06', '22:00', '21:00')).toMatchObject({
      tradingDay: '2027-01-05',
      whole: true,
    });
    expect(summaryRunOn('2027-01-06', '00:30', '00:00')).toMatchObject({
      tradingDay: '2027-01-05',
      whole: true,
    });
  });

  it('NOT-04 the last and the next time around `now`', () => {
    const now = at('2027-01-06T21:59');
    expect(lastSummaryRun(now, '22:00', '06:00').at).toEqual(at('2027-01-05T22:00'));
    expect(nextSummaryRun(now, '22:00', '06:00').at).toEqual(at('2027-01-06T22:00'));
    const sharp = at('2027-01-06T22:00');
    expect(lastSummaryRun(sharp, '22:00', '06:00').at).toEqual(sharp);
    expect(nextSummaryRun(sharp, '22:00', '06:00').at).toEqual(at('2027-01-07T22:00'));
  });

  it('NOT-04 a new time works from the same day only when it has not passed', () => {
    const setAt = at('2027-01-06T10:00');
    const due = (now: string, time: string) =>
      dueSummary(at(now), { time, dayStart: '06:00', setAt })?.tradingDay ?? null;
    expect(due('2027-01-06T10:01', '09:30')).toBeNull();
    expect(due('2027-01-07T09:30', '09:30')).toBe('2027-01-07');
    expect(due('2027-01-06T14:59', '15:00')).toBeNull();
    expect(due('2027-01-06T15:00', '15:00')).toBe('2027-01-06');
    // The worker was away at the time: it is made up for.
    expect(due('2027-01-07T01:00', '15:00')).toBe('2027-01-06');
    // But not half a day later.
    expect(due('2027-01-07T03:01', '15:00')).toBeNull();
  });
});
