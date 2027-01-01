import writeXlsxFile, { type Cell, type Row } from 'write-excel-file/node';
import { reportDecimal, type ReportColumnType, NOT_RECORDED } from '@dip-ledger/domain';
import {
  reportNotes,
  reportTables,
  type ReportColumn,
  type ReportDocument,
  type ReportRow,
} from '@dip-ledger/contracts';
import { SAMPLE_MARK } from '../common/sample-stamp.js';
import { color } from '@dip-ledger/ui';
import { logoSize, type ReportLogo } from './report-logo.js';
import { officeAddress, reportAsAtText, reportPeriodText } from './report-pdf.js';

// RPT-12, NFR-15 (P1.7, ADR 0014): any report as an Excel file, drawn from the same description as the
// screen and the PDF. Naira, litres and shares are number cells with their exact decimals, made from the
// integer's digits; days are date cells; all text is text, so "=SUM(…)" typed as a payee is never a formula.

const FORMAT: Partial<Record<ReportColumnType, string>> = {
  naira: '#,##0.00',
  quantity: '#,##0.0##',
  share: '0.00%',
  count: '0',
  day: 'ddd d mmm yyyy',
};

/**
 * A number cell for the decimal text. A JavaScript number writes back as the same shortest text, so the file
 * holds exactly these digits; a value with more than 15 significant digits could not, and is refused.
 */
export function exactNumber(decimal: string): number {
  const value = Number(decimal);
  if (String(value) !== decimal.replace(/^(-?)0+(?=\d)/, '$1'))
    throw new RangeError(`${decimal} cannot be written exactly as a spreadsheet number`);
  return value;
}

function cellOf(type: ReportColumnType, value: ReportRow[string] | undefined, bold: boolean): Cell {
  const fontWeight = bold ? ('bold' as const) : undefined;
  if (value === undefined) return null;
  if (value === null)
    return { value: NOT_RECORDED, type: String, fontWeight, textColor: color.slate };
  if (type === 'day')
    return { value: new Date(`${value}T00:00:00Z`), type: Date, format: FORMAT.day, fontWeight };
  const decimal = reportDecimal(type, value);
  if (decimal === null) return { value, type: String, fontWeight };
  return {
    value: exactNumber(decimal),
    type: Number,
    format: FORMAT[type],
    align: 'right',
    fontWeight,
  };
}

/**
 * The rows of the sheet: a heading of four lines, "Not final" and the warnings with their links, then each table with its column labels, its rows and its
 * total, and the notes.
 */
export function reportSheet(report: ReportDocument): Row[] {
  const text = (value: string, bold = false): Cell => ({
    value,
    type: String,
    fontWeight: bold ? 'bold' : undefined,
  });
  const rows: Row[] = [
    ...(report.sample ? [[text(SAMPLE_MARK, true)]] : []),
    [text(report.businessName, true)],
    [text(report.title, true)],
    [text(`${report.stationName} · ${reportPeriodText(report)}`)],
    [text(`As at ${reportAsAtText(report.asAt)}`)],
  ];
  const { notFinal, warnings, notes } = reportNotes(report);
  if (notFinal) rows.push([text(notFinal, true)]);
  for (const warning of warnings) {
    rows.push([text(warning.text, true)]);
    for (const { label, path } of warning.links)
      rows.push([
        {
          value: label,
          type: String,
          formula: `HYPERLINK(${quoted(officeAddress(path))},${quoted(label)})`,
          textDecoration: { underline: true },
        },
      ]);
  }
  for (const { title, columns, rows: lines, totals, empty, notes: own } of reportTables(report)) {
    rows.push([]);
    if (title !== null) rows.push([text(title, true)]);
    rows.push(columns.map((column) => text(column.label, true)));
    if (lines.length === 0) rows.push([text(empty)]);
    for (const row of lines)
      rows.push(columns.map((column) => cellOf(column.type, row[column.key], false)));
    if (totals) rows.push(columns.map((column) => cellOf(column.type, totals[column.key], true)));
    for (const note of own ?? []) rows.push([text(note)]);
  }
  if (notes.length > 0) {
    rows.push([]);
    for (const note of notes) rows.push([text(note)]);
  }
  rows.push([], [text('Powered by Dip Ledger')]);
  return rows;
}

const WIDTH: Record<ReportColumn['type'], number> = {
  text: 28,
  day: 18,
  naira: 18,
  count: 14,
  quantity: 14,
  share: 14,
};

/** A text inside a formula. */
const quoted = (text: string) => `"${text.replaceAll('"', '""')}"`;

/** More rows than this on top would leave no room for the figures under them. */
const MOST_STICKY = 12;

/** The rows above the first figures of a report of one table, its labels among them. */
function headRows(report: ReportDocument): number {
  const { notFinal, warnings } = reportNotes(report);
  return 6 + (notFinal ? 1 : 0) + warnings.reduce((sum, { links }) => sum + 1 + links.length, 0);
}

/** The logo's row, in points and in pixels. */
const LOGO_ROW = 48;
const LOGO_BOX = { width: 192, height: 60 };

/** The report as .xlsx bytes, with the business's logo in a row of its own above its name. */
export function reportXlsx(
  report: ReportDocument,
  logo: ReportLogo | null = null,
): Promise<Buffer> {
  const sticky = headRows(report) + (logo ? 1 : 0);
  const sheet = reportSheet(report);
  const tables = reportTables(report);
  const across = Math.max(...tables.map(({ columns }) => columns.length));
  return writeXlsxFile(logo ? [[{ value: '', type: String, height: LOGO_ROW }], ...sheet] : sheet, {
    ...(logo
      ? {
          images: [
            {
              content: logo.png,
              contentType: 'image/png',
              ...rounded(logoSize(logo, LOGO_BOX)),
              dpi: 96,
              anchor: { row: 1, column: 1 },
              title: report.businessName,
            },
          ],
        }
      : {}),
    sheet: report.title.slice(0, 31).replace(/[\\/?*[\]:]/g, ' '),
    // Tables under each other share the sheet's columns: each as wide as the widest needs.
    columns: Array.from({ length: across }, (_, index) => ({
      width: Math.max(
        ...tables.flatMap(({ columns }) => (columns[index] ? [WIDTH[columns[index].type]] : [])),
      ),
    })),
    // The labels of a report of one table stay in sight.
    ...(report.sections || sticky > MOST_STICKY ? {} : { stickyRowsCount: sticky }),
  }).toBuffer();
}

const rounded = ({ width, height }: { width: number; height: number }) => ({
  width: Math.max(1, Math.round(width)),
  height: Math.max(1, Math.round(height)),
});
