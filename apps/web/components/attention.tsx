// DEV-09 (CTO decision, 18 Dec 2026): the station manager's "Needs attention" list, fed by the
// upload journal. Presentational part of the page.
import { useState, type FormEvent } from 'react';
import type { AttentionItem } from '../lib/api';
import { formatLagos } from '../lib/time';

/** What the server did with it, in words. */
export function attentionStatus(item: AttentionItem): string {
  if (item.status === 'rejected') return 'Refused';
  // SHF-03 (ADR 0007 item 4): kept, valued at the price in force, and shown here for the manager.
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
  if (fields.length === 0) return <span className="muted">No details</span>;
  return (
    <details>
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
    <section className="panel">
      <h3>
        {refuse ? 'Refuse' : 'Approve'}: {inWords(item.table)} by {item.createdByName ?? 'Unknown'},{' '}
        {formatLagos(item.createdAt)}
      </h3>
      <p>
        {refuse
          ? 'It will not be applied. It stays on this list with your reason, and the device shows the reason too.'
          : `It is applied now, as made by ${item.createdByName ?? 'the person who made it'}.`}
      </p>
      <form onSubmit={submit} className="row">
        <input
          aria-label="Reason"
          placeholder={refuse ? 'Reason' : 'Note (optional)'}
          required={refuse}
          minLength={refuse ? 3 : undefined}
          maxLength={500}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
        <button type="submit" className={refuse ? 'danger' : undefined} disabled={busy}>
          {refuse ? 'Refuse' : 'Approve'}
        </button>
        <button type="button" className="link" onClick={onCancel}>
          Cancel
        </button>
      </form>
    </section>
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
  if (items.length === 0) return <p>Nothing needs attention. Every upload went through.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>Received</th>
          <th>Station</th>
          <th>Device</th>
          <th>Made by</th>
          <th>Made at</th>
          <th>Record</th>
          <th>What happened</th>
          <th>Reason</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {items.map((item) => (
          <tr key={item.id}>
            <td>{formatLagos(item.receivedAt)}</td>
            <td>{item.stationName}</td>
            <td>{item.deviceName}</td>
            <td>{item.createdByName ?? 'Unknown'}</td>
            <td>{formatLagos(item.createdAt)}</td>
            <td>
              {inWords(item.table)}
              <RecordData data={item.data} />
            </td>
            <td className={item.status === 'rejected' ? 'error' : undefined}>
              {attentionStatus(item)}
            </td>
            <td>{item.reason ?? item.code ?? ''}</td>
            <td>
              {item.status === 'held' && mayDecide(item) ? (
                <div className="row">
                  <button type="button" onClick={() => onDecide(item, 'approve')}>
                    Approve
                  </button>
                  <button type="button" className="danger" onClick={() => onDecide(item, 'refuse')}>
                    Refuse
                  </button>
                </div>
              ) : null}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
