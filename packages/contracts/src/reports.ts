import { z } from 'zod';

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

export interface ReportDocument {
  key: string;
  title: string;
  /** NFR-25: the business that issues it heads every copy. */
  businessName: string;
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
  /** Sentences under the table: what the figures leave out, what is not final. */
  notes: string[];
}

/** One report the person may open, for the Reports list. */
export interface ReportListItem {
  key: string;
  title: string;
  description: string;
  group: string;
  kind: ReportKind;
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
