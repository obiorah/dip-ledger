import { describe, expect, it } from 'vitest';
import {
  bookStockMilli,
  dipReminderTimes,
  dueDipReminders,
  isDeviceSilent,
  nextDipReminder,
} from './tank-alerts.js';

const L = (litres: number) => BigInt(litres) * 1000n;
/** An instant in Lagos (UTC+1). */
const lagos = (text: string) => new Date(`${text}+01:00`);

describe('tank alerts', () => {
  it('WET-10 BR-WET-07 book stock is the latest dip less what was sold after it', () => {
    const dip = { volumeMilli: L(5000), dippedAt: lagos('2026-12-16T06:10:00') };
    const at = (time: string) => lagos(`2026-12-16T${time}:00`);
    const moves = [
      // Sold before the dip: the dip already shows it.
      { entryType: 'sale' as const, quantityMilli: -L(900), occurredAt: at('06:00') },
      { entryType: 'sale' as const, quantityMilli: -L(1200), occurredAt: at('14:00') },
      // A reopened shift: its first closing undone, then posted again.
      { entryType: 'reversal' as const, quantityMilli: L(1200), occurredAt: at('14:00') },
      { entryType: 'sale' as const, quantityMilli: -L(1300), occurredAt: at('15:00') },
      { entryType: 'sale' as const, quantityMilli: -L(3900), occurredAt: at('22:00') },
    ];
    expect(bookStockMilli(dip, moves)).toBe(-L(200));
    expect(bookStockMilli(dip, moves.slice(0, 4))).toBe(L(3700));
    expect(bookStockMilli(dip, [])).toBe(L(5000));
    // A delivery or transfer is measured by its own after dip, which is this dip or one before it.
    const measured = [
      { entryType: 'delivery' as const, quantityMilli: L(20000), occurredAt: at('15:00') },
      { entryType: 'transfer_in' as const, quantityMilli: L(3000), occurredAt: at('16:00') },
      { entryType: 'transfer_out' as const, quantityMilli: -L(1000), occurredAt: at('17:00') },
    ];
    expect(bookStockMilli(dip, measured)).toBe(L(5000));
  });

  it('WET-02 the reminders fire 30 minutes after the day starts and 30 minutes before it ends', () => {
    expect(dipReminderTimes('2026-12-16', '06:00')).toEqual({
      opening: lagos('2026-12-16T06:30:00'),
      closing: lagos('2026-12-17T05:30:00'),
      end: lagos('2026-12-17T06:00:00'),
    });
    expect(dueDipReminders(lagos('2026-12-16T06:29:59'), '06:00')).toEqual([]);
    expect(dueDipReminders(lagos('2026-12-16T06:30:00'), '06:00')).toEqual([
      { tradingDay: '2026-12-16', dip: 'opening' },
    ]);
    expect(dueDipReminders(lagos('2026-12-17T05:45:00'), '06:00')).toEqual([
      { tradingDay: '2026-12-16', dip: 'opening' },
      { tradingDay: '2026-12-16', dip: 'closing' },
    ]);
    // A new day: yesterday's reminders are no longer due.
    expect(dueDipReminders(lagos('2026-12-17T06:05:00'), '06:00')).toEqual([]);
  });

  it('WET-02 the worker comes back at the next reminder', () => {
    expect(nextDipReminder(lagos('2026-12-16T06:00:00'), '06:00')).toEqual(
      lagos('2026-12-16T06:30:00'),
    );
    expect(nextDipReminder(lagos('2026-12-16T12:00:00'), '06:00')).toEqual(
      lagos('2026-12-17T05:30:00'),
    );
    expect(nextDipReminder(lagos('2026-12-17T05:30:00'), '06:00')).toEqual(
      lagos('2026-12-17T06:30:00'),
    );
  });

  it('NOT-03 a device is silent after more than 6 hours without a sync', () => {
    const last = lagos('2026-12-16T08:00:00');
    expect(isDeviceSilent(last, lagos('2026-12-16T14:00:00'))).toBe(false);
    expect(isDeviceSilent(last, lagos('2026-12-16T14:00:01'))).toBe(true);
  });
});
