// RPT-07, RPT-12, RPT-14, NFR-15: what the Reports pages work out, without React.
import type {
  ReportColumn,
  ReportExportStatus,
  ReportListItem,
  ReportValue,
} from '@dip-ledger/contracts';
import { reportCellText, REPORT_MAX_DAYS, reportDays } from '@dip-ledger/domain';
import type { ReportAsked } from './reports-api';
import { formatDay, formatLagos, formatShortDay } from './time';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export type ReportSpan = 'day' | 'period';

/**
 * The station and days in the address (?station=, ?from=, ?to=), or the defaults: today, and every station
 * (one station for someone who has only one). A station the person does not have is left out.
 */
export function askedReport(
  params: URLSearchParams,
  stationIds: readonly string[],
  today: string,
): ReportAsked & { span: ReportSpan } {
  const asked = params.get('station') ?? '';
  const stationId = stationIds.includes(asked)
    ? asked
    : stationIds.length === 1
      ? stationIds[0]!
      : '';
  const to = DAY.test(params.get('to') ?? '') ? params.get('to')! : today;
  const from = DAY.test(params.get('from') ?? '') ? params.get('from')! : to;
  return { stationId, from, to, span: from === to ? 'day' : 'period' };
}

/** RPT-03: the same for a report of one station and one day: the first station by default, and the last day. */
export function oneStationDay<T extends ReportAsked>(asked: T, stationIds: readonly string[]): T {
  return { ...asked, stationId: asked.stationId || (stationIds[0] ?? ''), from: asked.to };
}

/** A sentence when the days cannot be asked for, else null. The API checks again. */
export function periodProblem(from: string, to: string, today: string): string | null {
  if (!DAY.test(from) || !DAY.test(to)) return 'Choose the days.';
  if (from > to) return 'The first day cannot be after the last.';
  if (to > today) return 'The last day cannot be after today.';
  if (reportDays(from, to).length > REPORT_MAX_DAYS)
    return `Choose ${REPORT_MAX_DAYS} days or fewer.`;
  return null;
}

/** The Reports list under its headings, in the order the API gives. */
export function reportGroups(
  list: readonly ReportListItem[],
): { group: string; reports: ReportListItem[] }[] {
  const groups: { group: string; reports: ReportListItem[] }[] = [];
  for (const report of list) {
    const found = groups.find((each) => each.group === report.group);
    if (found) found.reports.push(report);
    else groups.push({ group: report.group, reports: [report] });
  }
  return groups;
}

/** A cell as the screen shows it: the same text as the PDF. */
export function cellText(column: ReportColumn, value: ReportValue | undefined): string {
  if (value === undefined) return '';
  if (column.type === 'day' && value !== null) return formatShortDay(value);
  return reportCellText(column.type, value);
}

/** Money, litres, counts and shares are figures: right-aligned in the figures font. */
export function isFigure(column: ReportColumn): boolean {
  return column.type !== 'text' && column.type !== 'day';
}

/** "Friday 1 January 2027", or "1 Jan 2027 to 31 Jan 2027". */
export function periodText(from: string, to: string): string {
  return from === to ? formatDay(from) : `${formatDay(from)} to ${formatDay(to)}`;
}

/** RPT-13: when the figures were read. */
export function asAtText(asAt: string): string {
  return `As at ${formatLagos(asAt)}`;
}

/**
 * RPT-12 (TODO(PRD-GAP), CTO 1 Jan 2027): every station together is exported with reports.company.export only;
 * a station is exported by whoever may open its report. Null when the buttons may be used.
 */
export function exportHint(stationId: string, mayExportCompany: boolean): string | null {
  return stationId === '' && !mayExportCompany ? 'Choose a station to export.' : null;
}

/** RPT-12: what the page of a background export says, by how far it is. */
export function exportStateText(
  exported: Pick<ReportExportStatus, 'status' | 'expiresAt'>,
): string {
  switch (exported.status) {
    case 'pending':
      return 'The file is being made. This page shows it as soon as it is ready.';
    case 'ready':
      return `The file is ready. It is deleted on ${formatLagos(exported.expiresAt!)}.`;
    case 'failed':
      return 'The file could not be made. Open the report and export it again.';
    case 'expired':
      return 'The file was deleted after 7 days. Open the report and export it again.';
  }
}
