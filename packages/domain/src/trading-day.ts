// BR-NUM-04: the trading day. Lagos is UTC+1 all year, with no daylight saving.

const LAGOS_OFFSET_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** BR-NUM-04: when a trading day starts unless the tenant sets another time. */
export const DEFAULT_TRADING_DAY_START = '06:00';

function startOffsetMs(dayStart: string): number {
  const match = /^([01]\d|2[0-3]):([0-5]\d)(?::00(?:\.0+)?)?$/.exec(dayStart);
  if (!match) throw new RangeError(`Not a time of day: ${dayStart}`);
  return (Number(match[1]) * 60 + Number(match[2])) * 60 * 1000;
}

/** PLT-14: the day start from a trading day on; the first of a list has no `from` and counts for all days before. */
export interface DayStartChange {
  from: string | null;
  start: string;
}

/**
 * When a tenant's trading days start: one time for every day, or, once the owner has changed it, each time with the
 * trading day it counts from, oldest first. A past day keeps the start it had, so no record moves (ADR 0015).
 */
export type DayStart = string | readonly DayStartChange[];

/** The start of one trading day. */
export function dayStartOn(tradingDay: string, dayStart: DayStart): string {
  if (typeof dayStart === 'string') return dayStart;
  const found = dayStart.findLast(({ from }) => from === null || from <= tradingDay);
  if (!found) throw new RangeError('A list of day starts begins with one that has no first day');
  return found.start;
}

function addDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** When a trading day starts. */
function startOf(tradingDay: string, dayStart: DayStart): number {
  return (
    Date.parse(`${tradingDay}T00:00:00.000Z`) +
    startOffsetMs(dayStartOn(tradingDay, dayStart)) -
    LAGOS_OFFSET_MS
  );
}

/**
 * BR-NUM-04: the trading day (YYYY-MM-DD) an instant belongs to. It runs from the tenant's day-start
 * time in Lagos (`tenants.trading_day_start`) to the start of the next one, and is named after the date it
 * starts on: with a 06:00 start, 02:00 on the 20th belongs to the 19th.
 */
export function tradingDayOf(at: Date, dayStart: DayStart): string {
  const date = new Date(at.getTime() + LAGOS_OFFSET_MS).toISOString().slice(0, 10);
  return startOf(date, dayStart) <= at.getTime() ? date : addDay(date, -1);
}

/** BR-NUM-04: the instants a trading day runs between: `from` is in it, `to` is in the next one. */
export function tradingDayBounds(tradingDay: string, dayStart: DayStart): { from: Date; to: Date } {
  const midnight = Date.parse(`${tradingDay}T00:00:00.000Z`);
  if (Number.isNaN(midnight) || new Date(midnight).toISOString().slice(0, 10) !== tradingDay) {
    throw new RangeError(`Not a date: ${tradingDay}`);
  }
  return {
    from: new Date(startOf(tradingDay, dayStart)),
    to: new Date(startOf(addDay(tradingDay, 1), dayStart)),
  };
}

/**
 * PLT-14: the day starts after the owner chooses `start` at `now`. It counts from the next trading day: the day that runs
 * now keeps its start and lasts until the next one begins. A change that had not begun yet is replaced, and choosing the
 * start of today again takes it back.
 */
export function changeDayStart(dayStart: DayStart, start: string, now: Date): DayStart {
  const today = tradingDayOf(now, dayStart);
  const begun = (
    typeof dayStart === 'string' ? [{ from: null, start: dayStart }] : dayStart
  ).filter(({ from }) => from === null || from <= today);
  const same = startOffsetMs(begun.at(-1)!.start) === startOffsetMs(start);
  const next = same ? begun : [...begun, { from: addDay(today, 1), start }];
  return next.length === 1 ? next[0]!.start : next;
}

/** PLT-14: the change that is still to come, or null. */
export function nextDayStart(
  dayStart: DayStart,
  now: Date,
): { from: string; start: string } | null {
  if (typeof dayStart === 'string') return null;
  const last = dayStart.at(-1);
  return last?.from && last.from > tradingDayOf(now, dayStart)
    ? { from: last.from, start: last.start }
    : null;
}

/**
 * PLT-14: the one start a station phone is given (it knows no list), and when that changes. At the earlier of the old and
 * the new start on the first day of the change, both put the moments before it in the same day, so the phone never names
 * a day that the server does not.
 */
export function dayStartForPhones(
  dayStart: DayStart,
  now: Date,
): { start: string; changesAt: Date | null } {
  if (typeof dayStart === 'string') return { start: dayStart, changesAt: null };
  const last = dayStart.at(-1)!;
  if (!last.from) return { start: last.start, changesAt: null };
  const before = dayStartOn(addDay(last.from, -1), dayStart);
  const at = Math.min(startOf(last.from, before), startOf(last.from, last.start));
  return at <= now.getTime()
    ? { start: last.start, changesAt: null }
    : { start: before, changesAt: new Date(at) };
}
