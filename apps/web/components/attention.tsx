// DEV-09 (CTO decision, 18 Dec 2026): the station manager's "Needs attention" list, fed by the
// upload journal. Presentational part of the page.
import { useState, type FormEvent } from 'react';
import type { AttentionItem } from '../lib/api';
import { formatLagos } from '../lib/time';
import { Card, DataTable, type Column } from './ui';

/** What the server did with it, in words. */
export function attentionStatus(item: AttentionItem): string {
  // INV-10 (CTO, 1 Jan 2027): the goods did arrive, but the sender took the transfer back first.
  if (item.status === 'rejected' && item.code === 'TRANSFER_TAKEN_BACK')
    return 'Arrived after it was taken back';
  if (item.status === 'rejected') return 'Refused';
  // SHF-03 (ADR 0007 item 4): kept, valued at the price in force, and shown here for the manager.
  if (item.status === 'applied' && item.code === 'FREE_ITEM_TO_CHECK') return 'Free item to check';
  // POS-12 (TODO(PRD-GAP) in the API's till-records): applied, its till's count left as it was.
  if (item.status === 'applied' && item.code === 'MADE_BEFORE_COUNT')
    return 'Made before the count, arrived after it';
  // DEV-04 (CTO, 2 Jan 2027): one line for a shift and phone; its records count as they are.
  if (item.status === 'applied' && item.code === 'RECORD_TIME') return 'Check the time';
  // SHF-06, POS-09 (CTO, 2 Jan 2027): an approval with a manager's PIN.
  if (item.status === 'applied' && item.code === 'APPROVER_TO_CHECK')
    return 'Check who approved it';
  if (item.status === 'applied' && item.code === 'APPROVAL_DENIED')
    return 'The manager says it was not them';
  // SHF-13 (ADR 0038): counted, and the report shows the total before it.
  if (item.status === 'applied' && item.code === 'TERMINAL_TOTAL_CHANGED')
    return 'Terminal total changed';
  if (item.status === 'applied')
    return item.code === 'PRICE_CORRECTED' ? 'Price corrected' : 'Applied';
  return item.fromRevokedDevice ? 'Held: from a removed device' : 'Held for approval';
}

/** A synced table or column name in words: `fuel_sales` is shown as "Fuel sales". */
export function inWords(name: string): string {
  const words = name.replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function RecordData({ data }: { data: AttentionItem['data'] }) {
  const fields = Object.entries(data);
  if (fields.length === 0) return <div className="muted">No details</div>;
  return (
    <details className="record-data">
      <summary>Details</summary>
      {fields.map(([name, value]) => (
        <div key={name}>
          {inWords(name)}: {typeof value === 'string' ? value : JSON.stringify(value)}
        </div>
      ))}
    </details>
  );
}

/** DEV-09: approve a held record, or refuse it with a reason. */
export function DecisionForm({
  item,
  decision,
  busy = false,
  onSubmit,
  onCancel,
}: {
  item: AttentionItem;
  decision: 'approve' | 'refuse';
  busy?: boolean;
  onSubmit: (reason: string) => void;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState('');
  const refuse = decision === 'refuse';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit(reason.trim());
  };
  return (
    <Card
      className="change-card"
      focus
      title={`${refuse ? 'Refuse' : 'Approve'}: ${inWords(item.table)} by ${item.createdByName ?? 'Unknown'}, ${formatLagos(item.createdAt)}`}
      sub={
        refuse
          ? 'It will not be applied. It stays on this list with your reason, and the device shows the reason too.'
          : `It is applied now, as made by ${item.createdByName ?? 'the person who made it'}.`
      }
    >
      <form onSubmit={submit} className="form-row">
        <input
          className="field grow"
          aria-label="Reason"
          placeholder={refuse ? 'Reason' : 'Note (optional)'}
          required={refuse}
          minLength={refuse ? 3 : undefined}
          maxLength={500}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
        <button type="submit" className={refuse ? 'btn danger' : 'btn'} disabled={busy}>
          {refuse ? 'Refuse' : 'Approve'}
        </button>
        <button type="button" className="btn alt" onClick={onCancel}>
          Cancel
        </button>
      </form>
    </Card>
  );
}

/**
 * DEV-09 (CTO, 28 Dec 2026): a refused entry, or an applied one that was flagged, can be marked dealt
 * with; a held one still needs approve or refuse.
 */
export function mayMarkDealt(item: AttentionItem): boolean {
  return item.status !== 'held' && !item.dealtWith;
}

/**
 * DEV-09 (CTO, 28 Dec 2026): the open list stops at 200 entries (ATTENTION_LIMIT in the contracts),
 * held ones first, and says how many more there are.
 */
export function moreText(shown: number, open: number): string {
  return `Showing ${shown} of ${open} open entries. Mark these as dealt with to see the rest.`;
}

/** DEV-09: mark the chosen entries dealt with, with an optional note. */
export function DealtForm({
  count,
  busy = false,
  onSubmit,
  onCancel,
}: {
  count: number;
  busy?: boolean;
  onSubmit: (note: string) => void;
  onCancel: () => void;
}) {
  const [note, setNote] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit(note.trim());
  };
  return (
    <Card
      className="change-card"
      focus
      title={count === 1 ? 'Mark 1 entry as dealt with' : `Mark ${count} entries as dealt with`}
      sub="It leaves the open list here and on the station phone. The upload itself is kept as it was; the filter Dealt with shows it again."
    >
      <form onSubmit={submit} className="form-row">
        <input
          className="field grow"
          aria-label="Note"
          placeholder="Note (optional)"
          maxLength={500}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
        <button type="submit" className="btn" disabled={busy}>
          Mark as dealt with
        </button>
        <button type="button" className="btn alt" onClick={onCancel}>
          Cancel
        </button>
      </form>
    </Card>
  );
}

export function AttentionTable({
  items,
  mayDecide,
  onDecide,
  chosen,
  onChoose,
  onDealt,
  empty = 'Nothing needs attention. Every upload went through.',
}: {
  items: AttentionItem[];
  /** sync.attention.decide at the item's station; without it the list is only to look at. */
  mayDecide: (item: AttentionItem) => boolean;
  onDecide: (item: AttentionItem, decision: 'approve' | 'refuse') => void;
  /** DEV-09: the entries chosen to mark dealt with together. */
  chosen?: ReadonlySet<string>;
  onChoose?: (item: AttentionItem, on: boolean) => void;
  /** DEV-09: mark one entry dealt with. Without it the list offers no marking. */
  onDealt?: (item: AttentionItem) => void;
  empty?: string;
}) {
  const dealtView = items.some((item) => item.dealtWith);
  const marks = (item: AttentionItem) => Boolean(onDealt) && mayMarkDealt(item) && mayDecide(item);
  const columns: Column<AttentionItem>[] = [
    ...(onChoose && items.some(marks)
      ? [
          {
            label: 'Choose',
            action: true,
            cell: (item: AttentionItem) =>
              marks(item) ? (
                <input
                  type="checkbox"
                  aria-label={`Choose ${inWords(item.table)} by ${item.createdByName ?? 'Unknown'}, ${formatLagos(item.receivedAt)}`}
                  checked={chosen?.has(item.id) ?? false}
                  onChange={(event) => onChoose(item, event.target.checked)}
                />
              ) : null,
          },
        ]
      : []),
    { label: 'Received', title: true, cell: (item) => formatLagos(item.receivedAt) },
    { label: 'Station', cell: (item) => item.stationName },
    { label: 'Device', cell: (item) => item.deviceName },
    { label: 'Made by', cell: (item) => item.createdByName ?? 'Unknown' },
    { label: 'Made at', cell: (item) => formatLagos(item.createdAt) },
    {
      label: 'Record',
      cell: (item) => (
        <>
          {inWords(item.table)}
          <RecordData data={item.data} />
        </>
      ),
    },
    {
      label: 'What happened',
      cell: (item) =>
        item.status === 'rejected' ? (
          <strong className="error-text">{attentionStatus(item)}</strong>
        ) : (
          attentionStatus(item)
        ),
    },
    { label: 'Reason', cell: (item) => item.reason ?? item.code ?? '' },
    ...(dealtView
      ? [
          {
            label: 'Dealt with',
            cell: (item: AttentionItem) =>
              item.dealtWith ? (
                <>
                  {item.dealtWith.byName ?? 'Unknown'}, {formatLagos(item.dealtWith.at)}
                  {item.dealtWith.note ? <div className="muted">{item.dealtWith.note}</div> : null}
                </>
              ) : null,
          },
        ]
      : []),
    {
      label: 'Decide',
      action: true,
      cell: (item) =>
        item.status === 'held' && mayDecide(item) ? (
          <div className="row-actions">
            <button type="button" className="btn" onClick={() => onDecide(item, 'approve')}>
              Approve
            </button>
            <button
              type="button"
              className="btn alt danger-text"
              onClick={() => onDecide(item, 'refuse')}
            >
              Refuse
            </button>
          </div>
        ) : marks(item) ? (
          <button type="button" className="btn alt" onClick={() => onDealt?.(item)}>
            Mark as dealt with
          </button>
        ) : null,
    },
  ];
  return (
    <DataTable
      columns={columns}
      rows={items}
      rowKey={(item) => item.id}
      caption="Needs attention"
      empty={empty}
    />
  );
}
