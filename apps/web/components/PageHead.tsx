'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { tradingDayOf, type DayStart } from '@dip-ledger/domain';
import { formatClock, formatDay } from '../lib/time';
import { useOffice } from './BackOffice';
import { NotificationsButton } from './NotificationsButton';

/** BR-NUM-04: "Tuesday 22 December 2026, 4:40 pm": the business's trading day, then the time in Lagos. */
export function nowText(at: Date, tradingDayStart: DayStart | null): string {
  const time = formatClock(at);
  return tradingDayStart ? `${formatDay(tradingDayOf(at, tradingDayStart))}, ${time}` : time;
}

/** The time, kept current while the page is open. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * NFR-25: the head of every back-office page: its title, the trading day and time in Lagos (or another
 * line, as on Settings), and the Notifications button. It shows at once, before the page's data loads.
 */
export function PageHead({
  title,
  sub,
  actions,
}: {
  title: ReactNode;
  sub?: ReactNode;
  /** The page's own buttons, beside Notifications (Shift reports: Print or save as PDF). */
  actions?: ReactNode;
}) {
  const { inbox, tradingDayStart, openNotifications } = useOffice();
  const now = useNow();
  return (
    <div className="head page-head no-print">
      <div>
        <h1>{title}</h1>
        <p className="muted">{sub ?? nowText(now, tradingDayStart)}</p>
      </div>
      <div className="page-actions">
        {actions}
        <NotificationsButton unread={inbox?.unread ?? 0} onOpen={openNotifications} />
      </div>
    </div>
  );
}
