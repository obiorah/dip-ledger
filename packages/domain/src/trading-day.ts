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

/**
 * BR-NUM-04: the trading day (YYYY-MM-DD) an instant belongs to. It runs from the tenant's day-start
 * time in Lagos (`tenants.trading_day_start`) to the same time next day, and is named after the date it
 * starts on: with a 06:00 start, 02:00 on the 20th belongs to the 19th.
 */
export function tradingDayOf(at: Date, dayStart: string): string {
  return new Date(at.getTime() + LAGOS_OFFSET_MS - startOffsetMs(dayStart))
    .toISOString()
    .slice(0, 10);
}

/** BR-NUM-04: the instants a trading day runs between: `from` is in it, `to` is in the next one. */
export function tradingDayBounds(tradingDay: string, dayStart: string): { from: Date; to: Date } {
  const midnight = Date.parse(`${tradingDay}T00:00:00.000Z`);
  if (Number.isNaN(midnight) || new Date(midnight).toISOString().slice(0, 10) !== tradingDay) {
    throw new RangeError(`Not a date: ${tradingDay}`);
  }
  const from = midnight + startOffsetMs(dayStart) - LAGOS_OFFSET_MS;
  return { from: new Date(from), to: new Date(from + DAY_MS) };
}
