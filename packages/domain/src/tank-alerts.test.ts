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
  const dipOf = (purpose: string, tradingDay: string, time: string, litres: number) => ({
    tankId: 't1',
    purpose,
    tradingDay,
    dippedAt: lagos(`${tradingDay}T${time}:00`).toISOString(),
    volumeMilli: L(litres),
  });
  const move = (tradingDay: string, litres: number) => ({ tradingDay, quantityMilli: L(litres) });

  it('BR-WET-07 WET-10 a closing dip taken before its shift closes is the book stock, not less its sales', () => {
    // The CTO's case: opening 21,000 L, 12,000 L sold, closing dip 9,000 L at 18:00, closed at 18:10.
    const dips = [
      dipOf('opening', '2026-12-28', '06:10', 21000),
      dipOf('closing', '2026-12-28', '18:00', 9000),
    ];
    const book = bookStockMilli(dips, 't1', [move('2026-12-28', -12000)]);
    expect(book).toEqual({ milli: L(9000), dip: dips[1] });
    // The next day's sales count from it.
    expect(
      bookStockMilli(dips, 't1', [move('2026-12-28', -12000), move('2026-12-29', -500)]),
    ).toMatchObject({ milli: L(8500) });
  });

  it('BR-WET-07 WET-10 with only an opening dip, every movement of that day and later counts', () => {
    const dips = [dipOf('opening', '2026-12-28', '06:10', 5000)];
    const moves = [
      move('2026-12-27', -4000), // the day before: the opening dip already shows it
      move('2026-12-28', 20000), // a delivery
      move('2026-12-28', -3000), // a closed shift
      move('2026-12-28', -1000), // a transfer out
      // A reopened shift: its first closing undone in the day it counted in, then posted again.
      move('2026-12-28', 3000),
      move('2026-12-28', -3200),
      move('2026-12-29', -500),
    ];
    expect(bookStockMilli(dips, 't1', moves)).toMatchObject({ milli: L(20300) });
    // A real negative stays negative.
    expect(bookStockMilli(dips, 't1', [move('2026-12-28', -5100)])).toMatchObject({
      milli: -L(100),
    });
  });

  it('BR-WET-02 WET-10 the day before’s closing dip is the opening stock, as in the reconciliation', () => {
    const dips = [
      dipOf('closing', '2026-12-27', '21:00', 7000),
      dipOf('opening', '2026-12-28', '06:10', 6900),
    ];
    expect(bookStockMilli(dips, 't1', [move('2026-12-28', -1000)])).toEqual({
      milli: L(6000),
      dip: dips[0],
    });
  });

  it('WET-10 a tank with no opening or closing dip has no book stock', () => {
    expect(bookStockMilli([dipOf('check', '2026-12-28', '10:00', 4000)], 't1', [])).toBeNull();
    expect(bookStockMilli([dipOf('opening', '2026-12-28', '06:10', 4000)], 't2', [])).toBeNull();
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
