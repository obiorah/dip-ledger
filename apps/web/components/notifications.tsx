import Link from 'next/link';
import type { NotificationItem, NotificationPreference } from '@dip-ledger/contracts';
import { isNotificationType, NOTIFICATION_RULES, SHIFT_ALERTS_TO } from '@dip-ledger/domain';
import type { Me } from '../lib/api';
import { can } from '../lib/session';
import { formatLagos } from '../lib/time';

/** The page a notification is about, for someone who may open it. */
export function pageFor(me: Me, { type, stationId }: NotificationItem): string | null {
  if (type === 'approval_requested' || type === 'variance_above_tier2')
    return can(me, 'shift.variance.approve.tier1', stationId) ? '/shifts' : null;
  return can(me, 'reports.station.view', stationId) ? '/shift-reports' : null;
}

/** NOT-02: the types this person can be told about. */
export function choicesFor(me: Me, preferences: NotificationPreference[]) {
  return preferences.filter(
    ({ type }) =>
      !isNotificationType(type) ||
      !NOTIFICATION_RULES[type].forApprovers ||
      can(me, SHIFT_ALERTS_TO),
  );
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

const CHANNEL_NAMES: Record<string, string> = { in_app: 'Inbox', email: 'Email' };

export function PreferenceTable({
  preferences,
  onChoose,
}: {
  preferences: NotificationPreference[];
  onChoose: (type: string, channel: string, enabled: boolean) => void;
}) {
  const channels = preferences[0]?.channels ?? [];
  return (
    <table>
      <thead>
        <tr>
          <th>Tell me when</th>
          {channels.map(({ channel }) => (
            <th key={channel}>{CHANNEL_NAMES[channel] ?? channel}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {preferences.map(({ type, name, channels: own }) => (
          <tr key={type}>
            <td>{name}</td>
            {own.map(({ channel, enabled, locked }) => (
              <td key={channel}>
                <input
                  type="checkbox"
                  aria-label={`${name}: ${CHANNEL_NAMES[channel] ?? channel}`}
                  checked={enabled}
                  disabled={locked}
                  onChange={(event) => onChoose(type, channel, event.target.checked)}
                />
                {locked ? <span className="muted"> Always on</span> : null}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
