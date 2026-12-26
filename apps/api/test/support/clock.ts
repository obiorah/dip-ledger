// Test support: times for records a test uploads, so a test does not depend on the hour it runs at.
import { DEFAULT_TRADING_DAY_START, tradingDayBounds, tradingDayOf } from '@dip-ledger/domain';

const MINUTE = 60_000;
const LAGOS_OFFSET = 60 * MINUTE;

/**
 * Now, for the times a test gives its records. `TEST_LAGOS_CLOCK=06:30` makes it the latest past 06:30 in
 * Lagos, to run a test as if at that hour (the server's own clock is not changed; every time stays past).
 */
export function testNow(clock = process.env.TEST_LAGOS_CLOCK): number {
  const real = Date.now();
  if (!clock) return real;
  const match = /^(\d{2}):(\d{2})$/.exec(clock);
  if (!match) throw new Error(`TEST_LAGOS_CLOCK must be HH:MM, not ${clock}`);
  const lagos = new Date(real + LAGOS_OFFSET);
  const at =
    Date.UTC(lagos.getUTCFullYear(), lagos.getUTCMonth(), lagos.getUTCDate()) +
    (Number(match[1]) * 60 + Number(match[2])) * MINUTE -
    LAGOS_OFFSET;
  return at <= real ? at : at - 24 * 60 * MINUTE;
}

/**
 * How many minutes to move a test's records so that minutes `first` to `last` after `start` fall in one
 * trading day: 0 when they already do, else back so `last` is a minute before the day start between them.
 * Never forward, so no record is in the future.
 */
export function minutesIntoOneDay(
  start: number,
  first: number,
  last: number,
  dayStart = DEFAULT_TRADING_DAY_START,
): number {
  const end = new Date(start + last * MINUTE);
  const endDay = tradingDayOf(end, dayStart);
  if (tradingDayOf(new Date(start + first * MINUTE), dayStart) === endDay) return 0;
  const { from } = tradingDayBounds(endDay, dayStart);
  return Math.floor((from.getTime() - MINUTE - end.getTime()) / MINUTE);
}
