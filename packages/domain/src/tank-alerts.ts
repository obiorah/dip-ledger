import { tradingDayBounds, tradingDayOf, type DayStart } from './trading-day.js';
import { dipThatCounts, openingDipOf, type DipTaken } from './wet-stock.js';

// NOT-03, WET-02, WET-10, BR-WET-07 (P1.4): when a tank or a device is worth telling someone about.

const MINUTE_MS = 60_000;

/** WET-02: a reminder 30 minutes after the day starts and 30 minutes before it ends. */
export const DIP_REMINDER_MS = 30 * MINUTE_MS;

/** NOT-03: a device not synced for more than 6 hours during trading. */
export const DEVICE_SILENT_MS = 6 * 60 * MINUTE_MS;

export interface LedgerMove {
  /** Signed: a delivery or transfer in adds, a sale or transfer out takes away, a reversal undoes. */
  quantityMilli: bigint;
  /** The trading day it counts in; for a reversal, the day of the entry it undoes (SHF-17). */
  tradingDay: string;
}

export interface BookStock<T> {
  milli: bigint;
  /** The dip the book stock starts from. */
  dip: T;
}

/**
 * WET-10, BR-WET-07: the tank's book stock now, on the basis of the daily reconciliation (BR-WET-02). The
 * latest trading day with an opening or closing dip decides: with a closing dip, that dip plus every
 * movement of later days; with only an opening, the day's opening stock (the day before's closing dip, else
 * its opening dip) plus every movement of that day and later ones. A tank with neither has no book stock: it
 * is never estimated.
 * TODO(PRD-GAP): the PRD does not say what "calculated stock" starts from. Default (CTO, 28 Dec 2026): the
 * reconciliation's basis, so a closing dip taken before its shift closes is not counted twice, and the
 * figure is the one the Tanks card shows for today until a closing dip is taken.
 *
 * Example: opening 21,000 L; 12,000 L sold; closing dip 9,000 L at 18:00, the shift closed at 18:10. The
 * closing dip is the book stock: 9,000 L, not 9,000 − 12,000 = −3,000 L.
 */
export function bookStockMilli<T extends DipTaken & { volumeMilli: bigint }>(
  dips: readonly T[],
  tankId: string,
  moves: readonly LedgerMove[],
): BookStock<T> | null {
  let latestDay: string | null = null;
  for (const dip of dips)
    if (
      dip.tankId === tankId &&
      (dip.purpose === 'opening' || dip.purpose === 'closing') &&
      (latestDay === null || dip.tradingDay > latestDay)
    )
      latestDay = dip.tradingDay;
  if (latestDay === null) return null;
  const day = latestDay;
  const closing = dipThatCounts(dips, tankId, day, 'closing');
  const base = closing ?? openingDipOf(dips, tankId, day);
  if (!base) return null;
  const counts = (move: LedgerMove) => (closing ? move.tradingDay > day : move.tradingDay >= day);
  return {
    milli: moves
      .filter(counts)
      .reduce((stock, move) => stock + move.quantityMilli, base.volumeMilli),
    dip: base,
  };
}

export type DipReminder = 'opening' | 'closing';

/**
 * WET-02: when a trading day's reminders fire. TODO(PRD-GAP): the PRD has a day-start time (PLT-14) but no
 * day-end time. Default: the day ends when the next one starts, so the closing reminder fires 30 minutes
 * before the next day starts.
 */
export function dipReminderTimes(
  tradingDay: string,
  dayStart: DayStart,
): Record<DipReminder, Date> & { end: Date } {
  const { from, to } = tradingDayBounds(tradingDay, dayStart);
  return {
    opening: new Date(from.getTime() + DIP_REMINDER_MS),
    closing: new Date(to.getTime() - DIP_REMINDER_MS),
    end: to,
  };
}

/** WET-02: the reminders of the day `now` is in that are due by now, in the order they fire. */
export function dueDipReminders(
  now: Date,
  dayStart: DayStart,
): { tradingDay: string; dip: DipReminder }[] {
  const tradingDay = tradingDayOf(now, dayStart);
  const times = dipReminderTimes(tradingDay, dayStart);
  return (['opening', 'closing'] as const)
    .filter((dip) => times[dip].getTime() <= now.getTime())
    .map((dip) => ({ tradingDay, dip }));
}

/** WET-02: the first reminder after `now`, today's or the next day's opening one. */
export function nextDipReminder(now: Date, dayStart: DayStart): Date {
  const times = dipReminderTimes(tradingDayOf(now, dayStart), dayStart);
  if (times.opening.getTime() > now.getTime()) return times.opening;
  if (times.closing.getTime() > now.getTime()) return times.closing;
  return dipReminderTimes(tradingDayOf(times.end, dayStart), dayStart).opening;
}

/** NOT-03: the device has gone more than 6 hours without syncing. */
export function isDeviceSilent(lastSyncedAt: Date, now: Date): boolean {
  return now.getTime() - lastSyncedAt.getTime() > DEVICE_SILENT_MS;
}
