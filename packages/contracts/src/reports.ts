import { z } from 'zod';
import type { WetStockTrend } from './wet-stock.js';

// RPT-07, RPT-12, RPT-14, NFR-15 (P1.7): one description of a report. The screen, the Excel file and the PDF
// draw this same document, so the three cannot disagree. Values are strings of integers (see
// `ReportColumnType` in packages/domain), null for a figure that was not recorded.

/** As REPORT_COLUMN_TYPES in packages/domain: text, day, count, naira (kobo), quantity (thousandths), share. */
export type ReportColumnType = 'text' | 'day' | 'count' | 'naira' | 'quantity' | 'share';
/** A string of the column's integer, or null: "Not recorded", never 0. */
export type ReportValue = string | null;
/** Figures of cash and sales, or of stock (storekeepers open stock reports only). */
export type ReportKind = 'cash' | 'stock';

const day = z.iso.date('Choose a day');

/** Which station and which trading days. Without a station, every station the person may open. */
export const reportQuery = z
  .object({
    stationId: z.guid('Choose a station').optional(),
    from: day,
    to: day,
  })
  .refine((query) => query.from <= query.to, {
    message: 'The first day cannot be after the last',
    path: ['to'],
  });
export type ReportQuery = z.infer<typeof reportQuery>;

export const REPORT_FORMATS = ['xlsx', 'pdf'] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];
export const reportExportQuery = z
  .object({
    stationId: z.guid('Choose a station').optional(),
    from: day,
    to: day,
    format: z.enum(REPORT_FORMATS, 'Choose Excel or PDF'),
  })
  .refine((query) => query.from <= query.to, {
    message: 'The first day cannot be after the last',
    path: ['to'],
  });
export type ReportExportQuery = z.infer<typeof reportExportQuery>;

export interface ReportColumn {
  key: string;
  label: string;
  type: ReportColumnType;
}

export type ReportRow = Record<string, ReportValue>;

/** One table of a report, drawn under its heading. */
export interface ReportSection {
  title: string;
  columns: ReportColumn[];
  rows: ReportRow[];
  totals: ReportRow | null;
  /** Shown instead of an empty table. */
  empty: string;
  /** Sentences under this table. */
  notes?: string[];
}

/** RPT-04: a tank's loss and gain by day, drawn on the screen with the chart of the Tanks page (WET-12). */
export type ReportTankTrend = WetStockTrend['tanks'][number];

/** A warning above the tables, with the pages of the back office where it is put right. */
export interface ReportWarning {
  text: string;
  /** `path` starts with "/"; the files write the whole address. */
  links: { label: string; path: string }[];
}

export interface ReportDocument {
  key: string;
  title: string;
  /** NFR-25: the business that issues it heads every copy. */
  businessName: string;
  /** ONB-05: made from sample data, and every copy says so. */
  sample?: true;
  /** The station's name, or "All stations" (those the person may open). */
  stationName: string;
  stationId: string | null;
  from: string;
  to: string;
  /** When the figures were read: a late upload can still change a past day (RPT-13). */
  asAt: string;
  columns: ReportColumn[];
  rows: ReportRow[];
  /** The total line, or null for a report without one. */
  totals: ReportRow | null;
  /** RPT-03: a report of several tables; `columns` and `rows` are then empty. Read both with reportTables(). */
  sections?: ReportSection[];
  /** RPT-04: charts above the tables, on the screen only: the tables have every figure of them. */
  trends?: ReportTankTrend[];
  /** What the figures leave out and would mislead without: above the tables, as "Not final" is. */
  warnings?: ReportWarning[];
  /** What a report of one table says when it has no row, instead of "Nothing was recorded for these days." */
  empty?: string;
  /** Sentences under the table: what the figures leave out, what is not final. */
  notes: string[];
}

/** The tables of a report, in order; a report of one table has no heading of its own. */
export function reportTables(
  report: Pick<ReportDocument, 'columns' | 'rows' | 'totals' | 'sections' | 'empty'>,
): (Omit<ReportSection, 'title'> & { title: string | null })[] {
  if (report.sections) return report.sections;
  const { columns, rows, totals, empty = 'Nothing was recorded for these days.' } = report;
  return [{ title: null, columns, rows, totals, empty }];
}

/** RPT-03: what goes above the tables, the "Not final" sentence and the warnings, apart from the notes under them. */
export function reportNotes(report: Pick<ReportDocument, 'notes' | 'warnings'>): {
  notFinal: string | null;
  warnings: ReportWarning[];
  notes: string[];
} {
  const { warnings = [] } = report;
  const [first, ...rest] = report.notes;
  return first?.startsWith('Not final')
    ? { notFinal: first, warnings, notes: rest }
    : { notFinal: null, warnings, notes: report.notes };
}

/** One report the person may open, for the Reports list. */
export interface ReportListItem {
  key: string;
  title: string;
  description: string;
  group: string;
  kind: ReportKind;
  /** RPT-03: it is always of one station and one day, so the page offers no other choice. */
  oneDay?: boolean;
}

/** RPT-12: an export too big to make at once: the worker makes it and emails its page. */
export interface ReportExportQueued {
  exportId: string;
  /** False for someone without an email address: the page is where they find it. */
  emailed: boolean;
}

/** RPT-12: a background export as its page shows it. */
export interface ReportExportStatus {
  id: string;
  title: string;
  stationName: string;
  from: string;
  to: string;
  format: ReportFormat;
  status: 'pending' | 'ready' | 'failed' | 'expired';
  requestedAt: string;
  /** When the file is deleted; null until it is ready. */
  expiresAt: string | null;
}

/** RPT-12: where the file is, for a few minutes. */
export interface ReportExportFile {
  url: string;
}
