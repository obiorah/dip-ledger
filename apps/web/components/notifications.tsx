import Link from 'next/link';
import type { NotificationItem } from '@dip-ledger/contracts';
import type { Me } from '../lib/api';
import type { PushState } from '../lib/push';
import { can } from '../lib/session';
import { formatLagos } from '../lib/time';

/**
 * The page a notification is about, for someone who may open it. A shift's opens its panel on Shifts
 * (README section 7), for someone who may decide and, unless it is a count to decide, read its figures.
 */
export function pageFor(
  me: Me,
  { type, stationId, entityType, entityId }: NotificationItem,
): string | null {
  if (entityType === 'sync_upload')
    return can(me, 'sync.attention.decide', stationId) ? '/attention' : null;
  const toDecide = type === 'approval_requested' || type === 'variance_above_tier2';
  const reports = can(me, 'reports.station.view', stationId);
  if (
    entityType === 'shift' &&
    can(me, 'shift.variance.approve.tier1', stationId) &&
    (toDecide || reports)
  )
    return `/shifts?shift=${entityId}`;
  if (toDecide) return null;
  return reports ? '/shift-reports' : null;
}

export function InboxList({
  me,
  items,
  onRead,
}: {
  me: Me;
  items: NotificationItem[];
  onRead: (ids: string[]) => void;
}) {
  if (items.length === 0) return <p className="muted">Nothing yet.</p>;
  const unread = items.filter((item) => !item.readAt).map((item) => item.id);
  return (
    <>
      {unread.length > 0 ? (
        <button type="button" className="link" onClick={() => onRead(unread)}>
          Mark all as read
        </button>
      ) : null}
      <ul className="inbox">
        {items.map((item) => {
          const href = pageFor(me, item);
          return (
            <li key={item.id} className={item.readAt ? undefined : 'unread'}>
              <p>
                <strong>{item.title}</strong>{' '}
                <span className="muted">
                  {formatLagos(item.createdAt)}
                  {item.readAt ? '' : ' · New'}
                </span>
              </p>
              <p>
                {item.body} {item.detail}
              </p>
              {href ? (
                <Link href={href} onClick={() => !item.readAt && onRead([item.id])}>
                  Open
                </Link>
              ) : null}{' '}
              {item.readAt ? null : (
                <button type="button" className="link" onClick={() => onRead([item.id])}>
                  Mark as read
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/**
 * NOT-07: one line under the inbox on whether push messages are on in this browser, with the way to
 * Settings. Nothing about push while it cannot work here or is not known yet; the link stays.
 */
export function PushLine({ state }: { state: PushState | null }) {
  const text =
    state === 'on'
      ? 'This browser gets your push messages. '
      : state === 'off'
        ? 'Push messages are off in this browser. '
        : state === 'blocked'
          ? 'This browser blocks push messages from Dip Ledger. '
          : '';
  return (
    <p className="muted push-line">
      {text}
      <Link href="/settings#how-to-tell-me">Choose how you are told in Settings</Link>
    </p>
  );
}
