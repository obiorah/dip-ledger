// NOT-04: the time of the daily summary in Settings.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { NotificationItem } from '@dip-ledger/contracts';
import { coversText, nextText, SummaryTimeForm } from '../components/daily-summary';
import { pageFor } from '../components/notifications';
import type { Me } from '../lib/api';

describe('NOT-04 the daily summary in Settings', () => {
  it('NOT-04 says in words which day a time covers', () => {
    expect(coversText('22:00', '06:00')).toBe(
      'At 10:00 pm you get the trading day that is running, so far.',
    );
    expect(coversText('06:30', '06:00')).toBe(
      'At 6:30 am you get the trading day that has just ended, the whole day.',
    );
    expect(coversText('', '06:00')).toBe('Choose a time.');
  });

  it('NOT-04 shows the time set, and the next summary with its day', () => {
    const summary = {
      time: '06:30',
      tradingDayStart: '06:00',
      next: { at: '2027-01-02T05:30:00Z', tradingDay: '2027-01-01', whole: true },
    };
    expect(nextText(summary)).toBe(
      'Next: 2 Jan 2027, 6:30 am, for Friday 1 January 2027, the whole day.',
    );
    const html = renderToStaticMarkup(
      <SummaryTimeForm summary={summary} onSave={() => undefined} />,
    );
    expect(html).toContain('type="time"');
    expect(html).toContain('value="06:30"');
  });

  it('NOT-04 its notification opens Home on the day it is about', () => {
    const item = {
      type: 'daily_summary',
      entityType: 'tenant',
      tradingDay: '2027-01-01',
    } as NotificationItem;
    expect(pageFor({} as Me, item)).toBe('/?day=2027-01-01');
  });
});
