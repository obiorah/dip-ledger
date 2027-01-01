import writeXlsxFile, { type Cell, type Row } from 'write-excel-file/node';
import { reportDecimal, type ReportColumnType, NOT_RECORDED } from '@dip-ledger/domain';
import type { ReportDocument, ReportRow } from '@dip-ledger/contracts';
import { color } from '@dip-ledger/ui';
import { reportAsAtText, reportPeriodText } from './report-pdf.js';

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

/** The rows of the sheet: a heading of four lines, the column labels, the rows, the total and the notes. */
export function reportSheet(report: ReportDocument): Row[] {
  const text = (value: string, bold = false): Cell => ({
    value,
    type: String,
    fontWeight: bold ? 'bold' : undefined,
  });
  const rows: Row[] = [
    [text(report.businessName, true)],
    [text(report.title, true)],
    [text(`${report.stationName} · ${reportPeriodText(report)}`)],
    [text(`As at ${reportAsAtText(report.asAt)}`)],
    [],
    report.columns.map((column) => text(column.label, true)),
  ];
  for (const row of report.rows)
    rows.push(report.columns.map((column) => cellOf(column.type, row[column.key], false)));
  if (report.totals)
    rows.push(
      report.columns.map((column) => cellOf(column.type, report.totals![column.key], true)),
    );
  if (report.notes.length > 0) {
    rows.push([]);
    for (const note of report.notes) rows.push([text(note)]);
  }
  rows.push([], [text('Powered by Dip Ledger')]);
  return rows;
}

/** The report as .xlsx bytes. */
export function reportXlsx(report: ReportDocument): Promise<Buffer> {
  return writeXlsxFile(reportSheet(report), {
    sheet: report.title.slice(0, 31).replace(/[\\/?*[\]:]/g, ' '),
    columns: report.columns.map((column) => ({
      width:
        column.type === 'text' ? 28 : column.type === 'day' || column.type === 'naira' ? 18 : 14,
    })),
    stickyRowsCount: 6,
  }).toBuffer();
}
