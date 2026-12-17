// Presentational parts of the Audit log page (PLT-13).
import type { AuditEntry, AuditFilters } from '../lib/api';
import { formatLagos, lagosDayEnd, lagosDayStart } from '../lib/time';

/** What the filter form holds: calendar days in Lagos time rather than instants. */
export interface AuditForm {
  fromDay: string;
  toDay: string;
  userId: string;
  stationId: string;
  action: string;
  entityType: string;
  entityId: string;
}

export const EMPTY_AUDIT_FORM: AuditForm = {
  fromDay: '',
  toDay: '',
  userId: '',
  stationId: '',
  action: '',
  entityType: '',
  entityId: '',
};

/** The API filters for the form. "To" includes the whole of that Lagos day. */
export function auditFilters(form: AuditForm): AuditFilters {
  return {
    from: form.fromDay ? lagosDayStart(form.fromDay) : undefined,
    to: form.toDay ? lagosDayEnd(form.toDay) : undefined,
    userId: form.userId || undefined,
    stationId: form.stationId || undefined,
    action: form.action || undefined,
    entityType: form.entityType || undefined,
    entityId: form.entityId || undefined,
  };
}

function summary(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}

export function AuditTable({
  entries,
  userName,
  stationName,
}: {
  entries: AuditEntry[];
  userName: (id: string | null) => string;
  stationName: (id: string | null) => string;
}) {
  if (entries.length === 0) return <p>No entries match.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>When (Lagos)</th>
          <th>Who</th>
          <th>Station</th>
          <th>Action</th>
          <th>Record</th>
          <th>Before</th>
          <th>After</th>
          <th>Reason</th>
        </tr>
      </thead>
      <tbody>
        {entries.map((entry) => (
          <tr key={entry.seq}>
            <td>{formatLagos(entry.serverAt)}</td>
            <td>{userName(entry.userId)}</td>
            <td>{entry.stationId ? stationName(entry.stationId) : ''}</td>
            <td>{entry.action}</td>
            <td>
              {entry.entityType}
              {entry.entityId ? ` ${entry.entityId.slice(0, 8)}` : ''}
            </td>
            <td className="mono">{summary(entry.before)}</td>
            <td className="mono">{summary(entry.after)}</td>
            <td>{entry.reason ?? ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
