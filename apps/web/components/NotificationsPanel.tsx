'use client';

// NOT-01 (web redesign part A, README section 7): the panel the Notifications button opens. Needs you first,
// then the latest other notifications, then the way to all of them and to how the person is told. Opening it
// marks nothing read; opening a notification from it does, as Open on Notifications does.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { NotificationInbox, NotificationItem } from '@dip-ledger/contracts';
import type { Me } from '../lib/api';
import { pageFor } from './notifications';
import { forInformation, needsOf, NOTHING_NEEDS_YOU, whenText, type Need } from './needs';
import { Loading, LoadError, Panel } from './ui';
import { useOpenShift } from './useShiftParam';
import { useToday } from './useToday';

export function NotificationsPanel({
  open,
  me,
  inbox,
  several,
  onClose,
  onRead,
}: {
  open: boolean;
  me: Me;
  inbox: NotificationInbox | null;
  several: boolean;
  onClose: () => void;
  onRead: (ids: string[]) => void;
}) {
  return (
    <Panel open={open} onClose={onClose} title="Notifications">
      {open ? (
        <PanelBody me={me} inbox={inbox} several={several} onClose={onClose} onRead={onRead} />
      ) : null}
    </Panel>
  );
}

function PanelBody({
  me,
  inbox,
  several,
  onClose,
  onRead,
}: {
  me: Me;
  inbox: NotificationInbox | null;
  several: boolean;
  onClose: () => void;
  onRead: (ids: string[]) => void;
}) {
  const router = useRouter();
  const openShift = useOpenShift();
  const { data, loadFailed, reload } = useToday(me, inbox);
  const now = new Date();
  const items = inbox?.items ?? [];
  const needs = data ? needsOf(me, data, items, now, several) : null;

  // The panel goes first, so the page it opens (or the shift panel) is not under it.
  const go = (need: Need) => {
    onClose();
    if (need.shiftId) openShift(need.shiftId);
    else if (need.href) router.push(need.href);
  };
  const openItem = (item: NotificationItem, href: string) => {
    if (!item.readAt) onRead([item.id]);
    onClose();
    router.push(href);
  };

  return (
    <>
      <section aria-labelledby="needs-you-panel">
        <h3 id="needs-you-panel">Needs you</h3>
        {needs ? (
          <NeedRows needs={needs} onGo={go} />
        ) : loadFailed ? (
          <LoadError onRetry={reload}>What needs you could not be loaded.</LoadError>
        ) : (
          <Loading lines={3} label="Loading what needs you" />
        )}
      </section>
      <section aria-labelledby="for-information">
        <h3 id="for-information">For information</h3>
        <InfoRows me={me} items={forInformation(items, needs ?? [])} now={now} onOpen={openItem} />
      </section>
      <div className="panel-actions" onClick={onClose}>
        <Link className="btn alt" href="/notifications">
          All notifications
        </Link>
        <Link className="btn alt" href="/settings#how-to-tell-me">
          How to tell me
        </Link>
      </div>
    </>
  );
}

/** Needs you in the panel: each a row that opens what it is about. */
export function NeedRows({ needs, onGo }: { needs: readonly Need[]; onGo: (need: Need) => void }) {
  if (needs.length === 0) return <p className="muted panel-empty">{NOTHING_NEEDS_YOU}</p>;
  return (
    <div className="stack-rows">
      {needs.map((need) => (
        <button key={need.key} type="button" className="tap-row" onClick={() => onGo(need)}>
          <b>{need.title}</b>
          <span className="muted tap-row-sub">{need.text}</span>
        </button>
      ))}
    </div>
  );
}

/** For information: the latest other notifications, each opening what it is about when the person may. */
export function InfoRows({
  me,
  items,
  now,
  onOpen,
}: {
  me: Me;
  items: readonly NotificationItem[];
  now: Date;
  onOpen: (item: NotificationItem, href: string) => void;
}) {
  if (items.length === 0) return <p className="muted panel-empty">Nothing else yet.</p>;
  return (
    <div className="stack-rows">
      {items.map((item) => {
        const href = pageFor(me, item);
        const lines = (
          <>
            <span className="info-text">
              <span className={item.readAt ? undefined : 'info-new'}>{item.title}</span>
              {item.detail ? <span className="muted tap-row-sub">{item.detail}</span> : null}
              {item.readAt ? null : <span className="sr-only"> (new)</span>}
            </span>
            <span className="muted sm info-at">{whenText(item.createdAt, now)}</span>
          </>
        );
        return href ? (
          <button
            key={item.id}
            type="button"
            className="tap-row info-row"
            onClick={() => onOpen(item, href)}
          >
            {lines}
          </button>
        ) : (
          <div key={item.id} className="tap-row info-row">
            {lines}
          </div>
        );
      })}
    </div>
  );
}
