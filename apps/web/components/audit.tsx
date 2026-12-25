// Presentational parts of the Audit log page (PLT-13).
import type { AuditEntry, AuditFilters, AuditPage, AuditPageAt } from '../lib/api';
import { formatLagos, lagosDayEnd, lagosDayStart } from '../lib/time';
import { DataTable, type Column } from './ui';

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
  const columns: Column<AuditEntry>[] = [
    { label: 'When (Lagos)', title: true, cell: (entry) => formatLagos(entry.serverAt) },
    { label: 'Who', cell: (entry) => userName(entry.userId) },
    { label: 'Station', cell: (entry) => (entry.stationId ? stationName(entry.stationId) : '') },
    // An action name such as device.registration_code.issued wraps rather than push the table out of its card.
    { label: 'Action', cell: (entry) => <span className="mono">{entry.action}</span> },
    {
      label: 'Record',
      cell: (entry) =>
        `${entry.entityType}${entry.entityId ? ` ${entry.entityId.slice(0, 8)}` : ''}`,
    },
    // README section 8: before and after wrap rather than widen the page.
    { label: 'Before', cell: (entry) => <span className="mono">{summary(entry.before)}</span> },
    { label: 'After', cell: (entry) => <span className="mono">{summary(entry.after)}</span> },
    { label: 'Reason', cell: (entry) => entry.reason ?? '' },
  ];
  return (
    <DataTable
      columns={columns}
      rows={entries}
      rowKey={(entry) => entry.seq}
      caption="Audit log"
      empty="No entries match."
    />
  );
}

/** PLT-13: the total that match, and Newer and Older, as in Price history. */
export function AuditPager({
  page,
  onPage,
}: {
  page: AuditPage;
  onPage: (at: AuditPageAt) => void;
}) {
  return (
    <div className="pager">
      <span className="muted">{page.total.toLocaleString('en-NG')} in all</span>
      <button
        type="button"
        className="btn alt"
        disabled={!page.newer}
        onClick={() => page.newer && onPage({ after: page.newer })}
      >
        Newer
      </button>
      <button
        type="button"
        className="btn alt"
        disabled={!page.older}
        onClick={() => page.older && onPage({ before: page.older })}
      >
        Older
      </button>
    </div>
  );
}
