// DEV-09 (CTO decision, 18 Dec 2026): the station manager's "Needs attention" list, fed by the
// upload journal. Presentational part of the page.
import type { AttentionItem } from '../lib/api';
import { formatLagos } from '../lib/time';

/** What the server did with it, in words. */
export function attentionStatus(item: AttentionItem): string {
  if (item.status === 'rejected') return 'Refused';
  return item.fromRevokedDevice ? 'Held: from a removed device' : 'Held for approval';
}

export function AttentionTable({ items }: { items: AttentionItem[] }) {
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
              {item.table} <span className="muted">{item.recordId}</span>
            </td>
            <td className={item.status === 'rejected' ? 'error' : undefined}>
              {attentionStatus(item)}
            </td>
            <td>{item.reason ?? item.code ?? ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
