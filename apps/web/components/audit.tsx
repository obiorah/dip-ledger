// Presentational parts of the Audit log page (PLT-13).
import type { AuditEntry, AuditFilters, AuditPage, AuditPageAt } from '../lib/api';
import { formatQuantity, formatNaira } from '@dip-ledger/domain';
import { naira } from '../lib/setup';
import { formatDay, formatLagos, lagosDayEnd, lagosDayStart } from '../lib/time';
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

const SHORT: Record<string, string> = {
  id: 'ID',
  rc: 'RC',
  tin: 'TIN',
  vat: 'VAT',
  pin: 'PIN',
  url: 'link',
};

/** "price_kobo" and "priceKobo" as people read them: "Price". */
function fieldName(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s_.]+/)
    .map((word) => word.toLowerCase())
    .filter((word, index, all) => index === 0 || index < all.length - 1 || !UNITS.has(word))
    .map((word) => SHORT[word] ?? word);
  const text = words.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
const UNITS = new Set(['kobo', 'milli', 'ml', 'bp', 'at']);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const WORDS = /^[a-z]+(_[a-z]+)+$/;
const WHOLE = /^-?\d+$/;

/** One value of an entry in words: money in naira, quantities as decimals, and "Not set" for nothing. */
function fieldValue(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return 'Not set';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  const text = String(value);
  if (WHOLE.test(text) && /kobo$/i.test(key)) return naira(text);
  if (WHOLE.test(text) && /(milli|_ml|Milli|Ml)$/.test(key)) return formatQuantity(BigInt(text));
  if (WHOLE.test(text) && /(_bp|Bp)$/.test(key)) return `${formatNaira(BigInt(text))}%`;
  if (UUID.test(text)) return text.slice(0, 8);
  if (INSTANT.test(text)) return formatLagos(text);
  if (DATE.test(text)) return formatDay(text);
  // "pending_approval", "per_transaction": the code's own words, without its underscores.
  if (WORDS.test(text)) return text.replaceAll('_', ' ');
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}

/** PLT-13: what an entry says of a record, a line for each value, in words. */
export function auditLines(value: unknown, key = ''): string[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) {
    const plain = value.every((each) => each === null || typeof each !== 'object');
    if (plain)
      return [
        `${named(key)}${value.length ? value.map((each) => fieldValue(key, each)).join(', ') : 'None'}`,
      ];
    return value.flatMap((each, index) => auditLines(each, `${key} ${index + 1}`.trim()));
  }
  if (typeof value !== 'object') return [`${named(key)}${fieldValue(key, value)}`];
  return Object.entries(value).flatMap(([name, each]) =>
    each !== null && typeof each === 'object'
      ? auditLines(each, key ? `${key} ${name}` : name)
      : [`${named(key ? `${key} ${name}` : name)}${fieldValue(name, each)}`],
  );
}
const named = (key: string) => (key ? `${fieldName(key)}: ` : '');

/** "22 Dec 2026," then "7:38 pm": each part kept whole, so the date takes two lines at most. */
function When({ at }: { at: string }) {
  const text = formatLagos(at);
  const cut = text.lastIndexOf(', ');
  return (
    <>
      <span className="nowrap">{text.slice(0, cut + 1)}</span>{' '}
      <span className="nowrap">{text.slice(cut + 2)}</span>
    </>
  );
}

/** "shift.close", breakable only after its dots and underscores, never inside a word. */
export function ActionName({ action }: { action: string }) {
  const parts = action.split(/(?<=[._])/);
  return (
    <span className="mono action-name">
      {parts.map((part, index) => (
        <span key={index}>
          {part}
          {index < parts.length - 1 ? <wbr /> : null}
        </span>
      ))}
    </span>
  );
}

const LINES = 8;

/** Before and After: empty when there is nothing, so a phone row says None. They give up the width. */
function told(value: unknown, other: unknown) {
  // What a new record leaves empty is no news; what a change empties is.
  const lines = auditLines(value).filter((line) => other || !line.endsWith(': Not set'));
  if (lines.length === 0) return '';
  const more = lines.length - LINES;
  return (
    <ul className="audit-lines">
      {lines.slice(0, LINES).map((line, index) => (
        <li key={index}>{line}</li>
      ))}
      {more > 0 ? <li className="muted">and {more} more, in the CSV file</li> : null}
    </ul>
  );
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
    // Two lines at most: the date, then the time.
    { label: 'When (Lagos)', title: true, cell: (entry) => <When at={entry.serverAt} /> },
    { label: 'Who', cell: (entry) => userName(entry.userId) },
    { label: 'Station', cell: (entry) => (entry.stationId ? stationName(entry.stationId) : '') },
    // An action name such as device.registration_code.issued wraps only after a dot or an underscore.
    { label: 'Action', cell: (entry) => <ActionName action={entry.action} /> },
    {
      label: 'Record',
      cell: (entry) =>
        `${entry.entityType}${entry.entityId ? ` ${entry.entityId.slice(0, 8)}` : ''}`,
    },
    // README section 8: before and after wrap rather than widen the page.
    { label: 'Before', cell: (entry) => told(entry.before, entry.after) },
    { label: 'After', cell: (entry) => told(entry.after, entry.before) },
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
