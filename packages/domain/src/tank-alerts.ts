import { tradingDayBounds, tradingDayOf } from './trading-day.js';
import type { TankLedgerType } from './wet-stock.js';

// NOT-03, WET-02, WET-10, BR-WET-07 (P1.4): when a tank or a device is worth telling someone about.

const MINUTE_MS = 60_000;

/** WET-02: a reminder 30 minutes after the day starts and 30 minutes before it ends. */
export const DIP_REMINDER_MS = 30 * MINUTE_MS;

/** NOT-03: a device not synced for more than 6 hours during trading. */
export const DEVICE_SILENT_MS = 6 * 60 * MINUTE_MS;

export interface LedgerMove {
  entryType: TankLedgerType;
  /** Signed: a delivery or transfer in adds, a sale or transfer out takes away, a reversal undoes. */
  quantityMilli: bigint;
  /** When it happened; for a reversal, when the entry it undoes happened. */
  occurredAt: Date;
}

/**
 * WET-10, BR-WET-07: the tank's book stock now. The latest dip, plus what was sold from the tank after it
 * (BR-WET-02 since that dip). A delivery or transfer has dips of its own after it on the tank, so the latest
 * dip already holds it. Without a dip there is no book stock: it is never estimated.
 * TODO(PRD-GAP): the PRD does not say what "calculated stock" starts from. Default: the latest dip of any
 * purpose, as it is the last time the tank was measured; a shift's sales count at its closing time.
 */
export function bookStockMilli(
  dip: { volumeMilli: bigint; dippedAt: Date },
  moves: readonly LedgerMove[],
): bigint {
  return moves
    .filter(
      (move) =>
        (move.entryType === 'sale' || move.entryType === 'reversal') &&
        move.occurredAt.getTime() > dip.dippedAt.getTime(),
    )
    .reduce((stock, move) => stock + move.quantityMilli, dip.volumeMilli);
}

export type DipReminder = 'opening' | 'closing';

/**
 * WET-02: when a trading day's reminders fire. TODO(PRD-GAP): the PRD has a day-start time (PLT-14) but no
 * day-end time. Default: the day ends when the next one starts, so the closing reminder fires 30 minutes
 * before the next day starts.
 */
export function dipReminderTimes(
  tradingDay: string,
  dayStart: string,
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
  dayStart: string,
): { tradingDay: string; dip: DipReminder }[] {
  const tradingDay = tradingDayOf(now, dayStart);
  const times = dipReminderTimes(tradingDay, dayStart);
  return (['opening', 'closing'] as const)
    .filter((dip) => times[dip].getTime() <= now.getTime())
    .map((dip) => ({ tradingDay, dip }));
}

/** WET-02: the first reminder after `now`, today's or the next day's opening one. */
export function nextDipReminder(now: Date, dayStart: string): Date {
  const times = dipReminderTimes(tradingDayOf(now, dayStart), dayStart);
  if (times.opening.getTime() > now.getTime()) return times.opening;
  if (times.closing.getTime() > now.getTime()) return times.closing;
  return dipReminderTimes(tradingDayOf(times.end, dayStart), dayStart).opening;
}

/** NOT-03: the device has gone more than 6 hours without syncing. */
export function isDeviceSilent(lastSyncedAt: Date, now: Date): boolean {
  return now.getTime() - lastSyncedAt.getTime() > DEVICE_SILENT_MS;
}
