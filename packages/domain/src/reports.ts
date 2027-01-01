// RPT-07, RPT-12, RPT-14, NFR-15 (P1.7): what every report shares. A report is one description (columns
// with a type, rows, totals and notes) that the screen, the Excel file and the PDF all draw, so the three
// cannot disagree. Values stay integers until they are shown: kobo, thousandths, hundredths of a percent.
import { divideHalfUp, formatNaira, formatQuantity, formatVolume } from './money.js';
import {
  effectiveGrant,
  roleGrant,
  type PermissionGrant,
  type RoleAssignment,
} from './permissions.js';

/**
 * How a column's values are kept and shown:
 * - `text`, `day` (YYYY-MM-DD, a trading day) and `count` (a whole number) as they are;
 * - `naira`: kobo;
 * - `quantity`: thousandths of the unit named in the column's label (millilitres for litres);
 * - `share`: hundredths of a percent (4250 is 42.50%).
 */
export const REPORT_COLUMN_TYPES = ['text', 'day', 'count', 'naira', 'quantity', 'share'] as const;
export type ReportColumnType = (typeof REPORT_COLUMN_TYPES)[number];

/**
 * A cell's value: a string of the column's integer (or the text), or null for a figure that was not
 * recorded, which shows as "Not recorded" and is never counted as 0.
 */
export type ReportValue = string | null;

/** RPT-12: past this many rows an export is made in the background and emailed as a link. */
export const EXPORT_ROW_LIMIT = 10_000;
/** RPT-12: how long the emailed link, and the file behind it, last. */
export const EXPORT_LINK_DAYS = 7;
/** TODO(PRD-GAP): the PRD gives no longest period; 92 days keeps a report of days to a quarter. */
export const REPORT_MAX_DAYS = 92;

export const NOT_RECORDED = 'Not recorded';

/** `part` as a share of `whole` in hundredths of a percent, a half rounded up; null when the whole is 0. */
export function shareOf(part: bigint, whole: bigint): bigint | null {
  if (whole === 0n) return null;
  return divideHalfUp(part * 10_000n, whole);
}

/** Hundredths of a percent as "42.50%". */
export function formatShare(hundredths: bigint): string {
  const sign = hundredths < 0n ? '-' : '';
  const size = hundredths < 0n ? -hundredths : hundredths;
  return `${sign}${size / 100n}.${(size % 100n).toString().padStart(2, '0')}%`;
}

/** The text of a cell as the screen and the PDF show it. Naira without the sign: the column says ₦. */
export function reportCellText(type: ReportColumnType, value: ReportValue): string {
  if (value === null) return NOT_RECORDED;
  switch (type) {
    case 'naira':
      return formatNaira(BigInt(value));
    case 'quantity':
      return formatVolume(BigInt(value));
    case 'share':
      return formatShare(BigInt(value));
    default:
      return value;
  }
}

/**
 * A number cell's exact decimal for a spreadsheet: "1234.56" from 123456 kobo, "12.345" from 12345
 * thousandths, "0.425" from 4250 hundredths of a percent. Made from the integer's digits, never from a sum
 * in floating point. Null for a value that is not a number cell.
 */
export function reportDecimal(type: ReportColumnType, value: ReportValue): string | null {
  if (value === null) return null;
  switch (type) {
    case 'naira':
      return plainDecimal(BigInt(value), 2);
    case 'quantity':
      return formatQuantity(BigInt(value)).replaceAll(',', '');
    case 'share':
      return plainDecimal(BigInt(value), 4);
    case 'count':
      return BigInt(value).toString();
    default:
      return null;
  }
}

function plainDecimal(value: bigint, decimals: number): string {
  const digits = (value < 0n ? -value : value).toString().padStart(decimals + 1, '0');
  const fraction = digits.slice(-decimals).replace(/0+$/, '');
  return `${value < 0n ? '-' : ''}${digits.slice(0, -decimals)}${fraction ? `.${fraction}` : ''}`;
}

/** The trading days from `from` to `to`, both included. Empty when `to` is before `from`. */
export function reportDays(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to; day = nextDay(day)) days.push(day);
  return days;
}

function nextDay(day: string): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + 1);
  return at.toISOString().slice(0, 10);
}

/** What a report is about: figures of cash and sales, or of stock. */
export type ReportKind = 'cash' | 'stock';

/**
 * RPT-14: whether the person may open a report of this kind for the station, or for all their stations
 * (`stationId` null). Storekeepers (`stock_only`) open stock reports only.
 */
export function mayOpenReport(
  assignments: readonly RoleAssignment[],
  kind: ReportKind,
  stationId: string | null,
): boolean {
  const fits = (grant: PermissionGrant | null | undefined) =>
    !!grant && (kind === 'stock' || grant.qualifier !== 'stock_only');
  if (stationId === null)
    return assignments.some((each) => fits(roleGrant(each.role, 'reports.station.view')));
  return fits(effectiveGrant(assignments, 'reports.station.view', stationId));
}

/**
 * RPT-12 (TODO(PRD-GAP), CTO 1 Jan 2027): who may export. The company's figures (every station together)
 * need `reports.company.export`; a manager exports any report they may open for their own station;
 * storekeepers export stock reports only.
 */
export function mayExportReport(
  assignments: readonly RoleAssignment[],
  kind: ReportKind,
  stationId: string | null,
): boolean {
  if (effectiveGrant(assignments, 'reports.company.export', null)) return true;
  return stationId !== null && mayOpenReport(assignments, kind, stationId);
}

/** How customers paid, in kobo. Account (credit) sales come with customer accounts in P2.6. */
export interface PaymentAmounts {
  cashKobo: bigint;
  cardKobo: bigint;
  transferKobo: bigint;
}

export interface PaymentMixLine extends PaymentAmounts {
  totalKobo: bigint;
  /** Hundredths of a percent of the total; null when nothing was sold. */
  cashShare: bigint | null;
  cardShare: bigint | null;
  transferShare: bigint | null;
}

/** RPT-07: a station's or a day's payments with each method's share. */
export function paymentMix(paid: PaymentAmounts): PaymentMixLine {
  const totalKobo = paid.cashKobo + paid.cardKobo + paid.transferKobo;
  return {
    ...paid,
    totalKobo,
    cashShare: shareOf(paid.cashKobo, totalKobo),
    cardShare: shareOf(paid.cardKobo, totalKobo),
    transferShare: shareOf(paid.transferKobo, totalKobo),
  };
}

/** Adds payments up; the total line's shares come from these sums, never from adding shares. */
export function addPayments(lines: readonly PaymentAmounts[]): PaymentAmounts {
  return lines.reduce<PaymentAmounts>(
    (sum, line) => ({
      cashKobo: sum.cashKobo + line.cashKobo,
      cardKobo: sum.cardKobo + line.cardKobo,
      transferKobo: sum.transferKobo + line.transferKobo,
    }),
    { cashKobo: 0n, cardKobo: 0n, transferKobo: 0n },
  );
}
