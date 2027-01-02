// NOT-04: when the daily owner summary goes out, and which trading day it covers.
import { tradingDayBounds, tradingDayOf, type DayStart } from './trading-day.js';
import { dayBefore } from './wet-stock.js';

const MINUTE = 60_000;
const DAY_MS = 24 * 60 * MINUTE;

/** NOT-04: what a new business starts with, in Africa/Lagos. Never used in place of the business's own time. */
export const DEFAULT_SUMMARY_TIME = '22:00';

/**
 * A time this soon after the trading day started covers the day that just ended (Obiorah, 1 Jan 2027).
 * TODO(PRD-GAP): NOT-04 does not say which day a summary in the morning covers.
 */
const MORNING_AFTER_MS = 3 * 60 * MINUTE;

/** A worker that was away still sends a summary this late; later than that it is old news. */
const STILL_SENT_MS = 12 * 60 * MINUTE;

export interface SummaryRun {
  /** When it is sent. */
  at: Date;
  /** The trading day it covers. */
  tradingDay: string;
  /** True for the day that just ended, false for the day that still runs: "so far today". */
  whole: boolean;
}

/**
 * The summary sent at `time` on a date in Lagos. Examples, with a trading day from 06:00: 22:00 on the 5th covers the 5th
 * so far; 06:30 on the 6th covers the whole 5th; 02:00 on the 6th covers the 5th so far, which runs until 06:00.
 */
export function summaryRunOn(date: string, time: string, dayStart: DayStart): SummaryRun {
  const at = tradingDayBounds(date, time).from;
  const running = tradingDayOf(at, dayStart);
  const whole =
    at.getTime() - tradingDayBounds(running, dayStart).from.getTime() <= MORNING_AFTER_MS;
  return { at, tradingDay: whole ? dayBefore(running) : running, whole };
}

/** The last time the summary was due, at or before `now`. */
export function lastSummaryRun(now: Date, time: string, dayStart: DayStart): SummaryRun {
  return summaryRunOn(tradingDayOf(now, time), time, dayStart);
}

/** The next one after `now`. */
export function nextSummaryRun(now: Date, time: string, dayStart: DayStart): SummaryRun {
  return summaryRunOn(tradingDayOf(new Date(now.getTime() + DAY_MS), time), time, dayStart);
}

/**
 * The summary to send at `now`, or null. A time that had already passed when it was set is not made up for: it works from
 * the next day.
 */
export function dueSummary(
  now: Date,
  of: { time: string; dayStart: DayStart; setAt: Date },
): SummaryRun | null {
  const last = lastSummaryRun(now, of.time, of.dayStart);
  const tooLate = now.getTime() - last.at.getTime() > STILL_SENT_MS;
  return tooLate || last.at.getTime() < of.setAt.getTime() ? null : last;
}

/** The same summary is sent to an owner once, whatever time it is set to afterwards. */
export const summaryKey = (tradingDay: string) => `daily_summary:${tradingDay}`;
