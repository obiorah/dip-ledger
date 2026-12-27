// DEV-09 (CTO decision, 18 Dec 2026): the station manager's "Needs attention" list, fed by the
// upload journal. Presentational part of the page.
import { useState, type FormEvent } from 'react';
import type { AttentionItem } from '../lib/api';
import { formatLagos } from '../lib/time';
import { Card, DataTable, type Column } from './ui';

/** What the server did with it, in words. */
export function attentionStatus(item: AttentionItem): string {
  if (item.status === 'rejected') return 'Refused';
  // SHF-03 (ADR 0007 item 4): kept, valued at the price in force, and shown here for the manager.
  if (item.status === 'applied' && item.code === 'FREE_ITEM_TO_CHECK') return 'Free item to check';
  // POS-12 (TODO(PRD-GAP) in the API's till-records): applied, its till's count left as it was.
  if (item.status === 'applied' && item.code === 'MADE_BEFORE_COUNT')
    return 'Made before the count, arrived after it';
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

export function AttentionTable({
  items,
  mayDecide,
  onDecide,
}: {
  items: AttentionItem[];
  /** sync.attention.decide at the item's station; without it the list is only to look at. */
  mayDecide: (item: AttentionItem) => boolean;
  onDecide: (item: AttentionItem, decision: 'approve' | 'refuse') => void;
}) {
  const columns: Column<AttentionItem>[] = [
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
        ) : null,
    },
  ];
  return (
    <DataTable
      columns={columns}
      rows={items}
      rowKey={(item) => item.id}
      caption="Needs attention"
      empty="Nothing needs attention. Every upload went through."
    />
  );
}
