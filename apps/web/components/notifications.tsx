import Link from 'next/link';
import type { NotificationItem, ShiftApproval } from '@dip-ledger/contracts';
import { tradingDayOf } from '@dip-ledger/domain';
import type { Me } from '../lib/api';
import type { PushState } from '../lib/push';
import { tillPage } from '../lib/mart';
import { can } from '../lib/session';
import { formatClock, formatLagos } from '../lib/time';
import { decideText, decideTitle, meterTitle } from './needs';
import { Card, Chip, Empty } from './ui';

/**
 * The page a notification is about, for someone who may open it. A shift's opens its panel on Shifts
 * (README section 7), for someone who may decide and, unless it is a count to decide, read its figures.
 */
const TANK_ALERTS = new Set<string>([
  'tank_low_level',
  'tank_negative_stock',
  'wetstock_variance',
  'dip_missing',
]);

export function pageFor(
  me: Me,
  { type, stationId, entityType, entityId, tradingDay }: NotificationItem,
): string | null {
  // BIL-05: about the plan; opens the billing page.
  if (entityType === 'subscription') return can(me, 'subscription.manage') ? '/billing' : null;
  // NOT-04: the daily summary opens Home on its day.
  if (type === 'daily_summary') return tradingDay ? `/?day=${tradingDay}` : '/';
  if (entityType === 'sync_upload')
    return can(me, 'sync.attention.decide', stationId) ? '/attention' : null;
  // INV-04: goods received above their order open Shop stock, where they are approved.
  if (entityType === 'goods_receipt')
    return can(me, 'goods.receive', stationId)
      ? `/stock?tab=receipts${stationId ? `&station=${encodeURIComponent(stationId)}` : ''}`
      : null;
  // INV-06: a count above the limit opens Shop stock's counts, where it is approved.
  if (entityType === 'stock_count')
    return can(me, 'stock.count', stationId) || can(me, 'stock.adjustment.approve', stationId)
      ? `/stock?tab=counts${stationId ? `&station=${encodeURIComponent(stationId)}` : ''}${entityId ? `&count=${encodeURIComponent(entityId)}` : ''}`
      : null;
  // INV-07: a write-off to decide, or decided, opens Shop stock's write-offs.
  if (entityType === 'stock_write_off')
    return can(me, 'stock.writeoff.request', stationId) ||
      can(me, 'stock.adjustment.approve', stationId)
      ? `/stock?tab=write-offs${stationId ? `&station=${encodeURIComponent(stationId)}` : ''}${entityId ? `&writeOff=${encodeURIComponent(entityId)}` : ''}`
      : null;
  // BR-MRT-03: a drum opened that the books did not have opens what is in stock there.
  if (entityType === 'stock_drum_opening')
    return can(me, 'stock.adjustment.approve', stationId)
      ? `/stock${stationId ? `?station=${encodeURIComponent(stationId)}` : ''}`
      : null;
  // INV-10: a transfer that arrived with differences opens Shop stock's transfers, at the station told.
  if (entityType === 'stock_transfer')
    return can(me, 'stock.transfer', stationId)
      ? `/stock?tab=transfers${stationId ? `&station=${encodeURIComponent(stationId)}` : ''}${entityId ? `&transfer=${encodeURIComponent(entityId)}` : ''}`
      : null;
  if (entityType === 'till_session')
    return tillPage(can(me, 'reports.station.view', stationId), stationId, entityId);
  // SHF-06, POS-09: a manager says an approval was not theirs; its record is marked there.
  if (entityType === 'pin_approval')
    return can(me, 'sync.attention.view', stationId) ? '/attention' : null;
  const toDecide = type === 'approval_requested' || type === 'variance_above_tier2';
  const reports = can(me, 'reports.station.view', stationId);
  if (
    entityType === 'shift' &&
    can(me, 'shift.variance.approve.tier1', stationId) &&
    (toDecide || reports)
  )
    return `/shifts?shift=${entityId}`;
  if (toDecide) return null;
  // NOT-03 (P1.4): a silent device opens Devices, where it is seen and revoked.
  if (type === 'device_not_synced')
    return can(me, 'device.register', stationId) ? '/devices' : null;
  if (!reports) return null;
  const station = stationId ? `station=${encodeURIComponent(stationId)}` : '';
  // WET-04: a short delivery opens Deliveries at its station, where its claim is.
  if (type === 'delivery_short') return `/deliveries${station ? `?${station}` : ''}`;
  // WET-02, WET-07, WET-10, BR-WET-07: a tank alert opens Tanks at its station, on its trading day.
  if (TANK_ALERTS.has(type)) {
    const query = new URLSearchParams();
    if (stationId) query.set('station', stationId);
    if (tradingDay) query.set('day', tradingDay);
    return `/tanks${query.size > 0 ? `?${query.toString()}` : ''}`;
  }
  // README section 7: a report opens at its station, and on the trading day of the shift it is about.
  const query = new URLSearchParams();
  if (stationId) query.set('station', stationId);
  if (entityType === 'shift' && tradingDay) query.set('day', tradingDay);
  const at = query.size > 0 ? `?${query.toString()}` : '';
  return `/shift-reports${at}${entityType === 'shift' ? `#shift-${entityId}` : ''}`;
}

/**
 * NOT-01: the words of an inbox row, as Needs you and the panel write them (#86): full names, the pump, and
 * figures written out. A count the person may decide reads "Approve Musa Ibrahim’s shortage of ₦6,500";
 * a meter gap names the nozzle and the litres. Everything else keeps the server's title, text and detail.
 */
export function inboxWords(
  item: NotificationItem,
  approvals: readonly ShiftApproval[],
  now: Date,
  several: boolean,
): { title: string; text: string } {
  const plain = { title: item.title, text: [item.body, item.detail].filter(Boolean).join(' ') };
  if (item.type === 'meter_anomaly')
    return { title: meterTitle(item), text: item.detail || item.body };
  // Only the request to decide takes the words of a decision; "Large cash variance" keeps its own.
  if (item.type !== 'approval_requested' || item.entityType !== 'shift') return plain;
  const approval = approvals.find((one) => one.shiftId === item.entityId);
  const last = approval?.declarations.at(-1);
  if (!approval || !approval.canDecide || !last || last.decision) return plain;
  return { title: decideTitle(approval), text: decideText(approval, now, several) };
}

/** "2:04 pm" today, "20 Dec 2026, 9:00 am" on another day, in Lagos. */
export function inboxWhen(at: string, now: Date): string {
  const then = new Date(at);
  return tradingDayOf(then, '00:00') === tradingDayOf(now, '00:00')
    ? formatClock(then)
    : formatLagos(at);
}

/** NOT-01: the inbox in one card, with Mark all as read, Open and Mark as read as they work now. */
export function InboxList({
  me,
  items,
  approvals = [],
  several = false,
  now = new Date(),
  onRead,
}: {
  me: Me;
  items: NotificationItem[];
  approvals?: readonly ShiftApproval[];
  several?: boolean;
  now?: Date;
  onRead: (ids: string[]) => void;
}) {
  const unread = items.filter((item) => !item.readAt).map((item) => item.id);
  return (
    <Card
      title="Inbox"
      className="inbox-card"
      actions={
        unread.length > 0 ? (
          <button type="button" className="btn alt" onClick={() => onRead(unread)}>
            Mark all as read
          </button>
        ) : null
      }
    >
      {items.length === 0 ? (
        <Empty>Nothing yet.</Empty>
      ) : (
        <ul className="inbox">
          {items.map((item) => {
            const href = pageFor(me, item);
            const { title, text } = inboxWords(item, approvals, now, several);
            return (
              <li key={item.id} className="note">
                <div>
                  <span className="note-title">{title}</span>
                  {item.readAt ? null : <Chip tone="wait">New</Chip>}
                  {text ? <p className="muted note-text">{text}</p> : null}
                  {href || !item.readAt ? (
                    <div className="note-actions">
                      {href ? (
                        <Link
                          className="btn alt"
                          href={href}
                          onClick={() => !item.readAt && onRead([item.id])}
                        >
                          Open
                        </Link>
                      ) : null}
                      {item.readAt ? null : (
                        <button type="button" className="btn alt" onClick={() => onRead([item.id])}>
                          Mark as read
                        </button>
                      )}
                    </div>
                  ) : null}
                </div>
                <span className="muted sm note-at">{inboxWhen(item.createdAt, now)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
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
