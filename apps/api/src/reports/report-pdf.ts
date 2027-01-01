import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { reportCellText, type ReportColumnType } from '@dip-ledger/domain';
import {
  reportNotes,
  reportTables,
  type ReportDocument,
  type ReportRow,
  type ReportSection,
} from '@dip-ledger/contracts';
import { color } from '@dip-ledger/ui';
import { stampSample } from '../common/sample-stamp.js';
import { logoSize, type ReportLogo } from './report-logo.js';

// RPT-12, NFR-15, NFR-25 (P1.7): any report as a PDF, drawn from the same description as the screen and the
// Excel file. It is the tenant's document: headed by the business, in the brand's colours and faces (ADR 0022),
// with Dip Ledger only as a small "Powered by" mark.

const FONTS = fileURLToPath(new URL('../../assets/fonts/', import.meta.url));
const FACE = {
  display: `${FONTS}plus-jakarta-sans-700.ttf`,
  body: `${FONTS}inter-400.ttf`,
  bodyStrong: `${FONTS}inter-600.ttf`,
  figures: `${FONTS}ibm-plex-mono-500.ttf`,
} as const;

const LAGOS_DAY = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const LAGOS_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

/** A trading day as "Fri 1 Jan 2027". */
export function reportDayText(day: string): string {
  return LAGOS_DAY.format(new Date(`${day}T12:00:00Z`)).replace(',', '');
}

/** "Fri 1 Jan 2027", or "Fri 1 Jan 2027 to Sun 31 Jan 2027". */
export function reportPeriodText(report: Pick<ReportDocument, 'from' | 'to'>): string {
  return report.from === report.to
    ? reportDayText(report.from)
    : `${reportDayText(report.from)} to ${reportDayText(report.to)}`;
}

/** The "as at" time, in Lagos. */
export function reportAsAtText(asAt: string): string {
  return LAGOS_TIME.format(new Date(asAt));
}

/** The whole address of a page of the back office, for a link in a file. */
export const officeAddress = (path: string) => `${process.env.APP_URL ?? ''}${path}`;

const NUMERIC: readonly ReportColumnType[] = ['count', 'naira', 'quantity', 'share'];

function cell(type: ReportColumnType, value: ReportRow[string] | undefined): string {
  if (value === undefined) return '';
  return type === 'day' && value !== null ? reportDayText(value) : reportCellText(type, value);
}

const CELL_SIZE = 8.5;
const SMALLEST_SIZE = 6;
/** The space between a cell's text and its column's edges, both sides together. */
const PADDING = 8;

/**
 * Each column as wide as its widest figure, so a figure never breaks over two lines; the text columns share what is
 * left. When that is too wide for the page the letters get smaller, down to a size that can still be read.
 */
function columnWidths(
  doc: InstanceType<typeof PDFDocument>,
  report: Pick<ReportSection, 'columns' | 'rows' | 'totals'>,
  width: number,
): { size: number; widths: number[] } {
  const widest = (face: string, size: number, texts: Iterable<string>) => {
    doc.font(face).fontSize(size);
    let most = 0;
    // Long files repeat many texts; each is measured once.
    for (const text of new Set(texts)) most = Math.max(most, doc.widthOfString(text));
    return most;
  };
  const needed = report.columns.map((column) => {
    const label = widest('body-strong', 8, column.label.split(' '));
    const face = NUMERIC.includes(column.type) ? 'figures' : 'body';
    const body = Math.max(
      widest(
        face,
        CELL_SIZE,
        report.rows.map((row) => cell(column.type, row[column.key])),
      ),
      // The total line is set in the strong face.
      widest('body-strong', CELL_SIZE, [cell(column.type, report.totals?.[column.key])]),
    );
    // A long text may wrap; it asks for no more than a good line.
    const most = column.type === 'text' ? Math.min(body, 150) : body;
    return { label, body: Math.max(most, column.type === 'text' ? 40 : 0) };
  });
  const totalAt = (size: number) =>
    needed.map(({ label, body }) => Math.max(label, (body * size) / CELL_SIZE) + PADDING + 1);
  const sum = (each: number[]) => each.reduce((all, one) => all + one, 0);
  let size = CELL_SIZE;
  while (size > SMALLEST_SIZE && sum(totalAt(size)) > width) size -= 0.5;
  const least = totalAt(size);
  const spare = width - sum(least);
  if (spare < 0) return { size, widths: least.map((each) => (each * width) / sum(least)) };
  // Most of what is left goes to the text, and some between the figures, so that they stand apart.
  const weight = (type: ReportColumnType) => (type === 'text' ? 3 : 1);
  const weights = sum(report.columns.map(({ type }) => weight(type)));
  return {
    size,
    widths: least.map(
      (each, index) => each + (spare * weight(report.columns[index]!.type)) / weights,
    ),
  };
}

const LOGO_BOX = { width: 130, height: 42 };

/** The report as PDF bytes, with the business's logo at the top right of the first page. */
export function reportPdf(report: ReportDocument, logo: ReportLogo | null = null): Promise<Buffer> {
  // Landscape when the columns would not fit on an upright page.
  const tables = reportTables(report);
  const layout = tables.some(({ columns }) => columns.length > 6) ? 'landscape' : 'portrait';
  const doc = new PDFDocument({
    size: 'A4',
    layout,
    margin: 40,
    bufferPages: true,
    info: { Title: `${report.title} ${report.businessName}`, Author: report.businessName },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  doc.registerFont('display', FACE.display);
  doc.registerFont('body', FACE.body);
  doc.registerFont('body-strong', FACE.bodyStrong);
  doc.registerFont('figures', FACE.figures);

  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const bottomLimit = () => doc.page.height - doc.page.margins.bottom - 24;

  // Header: the business, the report, the station and period, and when the figures were read.
  const top = doc.page.margins.top;
  const drawn = logo ? logoSize(logo, LOGO_BOX) : null;
  if (logo && drawn) doc.image(logo.png, left + width - drawn.width, top, drawn);
  doc
    .font('display')
    .fontSize(16)
    .fillColor(color.ink)
    .text(report.businessName, left, top, { width: width - (drawn ? drawn.width + 16 : 0) });
  doc.moveDown(0.5);
  if (drawn) doc.y = Math.max(doc.y, top + drawn.height + 8);
  doc.rect(left, doc.y, width, 2).fill(color.amber);
  doc.moveDown(0.6);
  doc.font('display').fontSize(13).fillColor(color.ink).text(report.title, left, doc.y, { width });
  doc
    .font('body')
    .fontSize(9)
    .fillColor(color.slate)
    .text(`${report.stationName} · ${reportPeriodText(report)}`, { width });
  doc.text(`As at ${reportAsAtText(report.asAt)}`, { width });
  doc.moveDown(0.8);
  const { notFinal, warnings, notes } = reportNotes(report);
  if (notFinal) {
    doc.font('body-strong').fontSize(9).fillColor(color.ink).text(notFinal, left, doc.y, { width });
    doc.moveDown(0.8);
  }
  for (const warning of warnings) {
    doc.font('body-strong').fontSize(9).fillColor(color.ink);
    doc.text(warning.text, left, doc.y, { width });
    doc.font('body');
    for (const { label, path } of warning.links)
      doc.text(label, left, doc.y + 2, { width, link: officeAddress(path), underline: true });
    doc.moveDown(0.8);
  }

  for (const [index, table] of tables.entries()) {
    if (index > 0) doc.y += 14;
    // A heading stays with the head of its table and a first row.
    if (table.title !== null) {
      if (doc.y + 70 > bottomLimit()) {
        doc.addPage();
        doc.y = doc.page.margins.top;
      }
      doc
        .font('display')
        .fontSize(10.5)
        .fillColor(color.ink)
        .text(table.title, left, doc.y, { width });
      doc.moveDown(0.4);
    }
    doc.y = drawTable(table);
  }

  function drawTable(table: (typeof tables)[number]): number {
    const { size, widths } = columnWidths(doc, table, width);
    let x = left;
    const cols = table.columns.map((column, index) => {
      const w = widths[index]!;
      const placed = {
        ...column,
        x,
        w,
        align: NUMERIC.includes(column.type) ? 'right' : 'left',
      } as const;
      x += w;
      return placed;
    });

    const head = (top: number) => {
      const height =
        Math.max(
          ...cols.map((col) =>
            doc
              .font('body-strong')
              .fontSize(8)
              .heightOfString(col.label, { width: col.w - 8 }),
          ),
        ) + 10;
      doc.rect(left, top, width, height).fill(color['ink-tint']);
      doc.font('body-strong').fontSize(8).fillColor(color.ink);
      for (const col of cols)
        doc.text(col.label, col.x + 4, top + 5, { width: col.w - 8, align: col.align });
      return top + height + 4;
    };
    const line = (top: number, row: ReportRow, strong: boolean) => {
      const face = (type: ReportColumnType) =>
        strong ? 'body-strong' : NUMERIC.includes(type) ? 'figures' : 'body';
      const texts = cols.map((col) => cell(col.type, row[col.key]));
      const height = Math.max(
        12,
        ...cols.map((col, index) =>
          doc
            .font(face(col.type))
            .fontSize(size)
            .heightOfString(texts[index]!, { width: col.w - 8 }),
        ),
      );
      let at = top;
      if (at + height > bottomLimit()) {
        doc.addPage();
        at = head(doc.page.margins.top);
      }
      cols.forEach((col, index) => {
        const text = texts[index]!;
        doc
          .font(face(col.type))
          .fontSize(size)
          .fillColor(row[col.key] === null ? color.slate : color.ink)
          .text(text, col.x + 4, at, { width: col.w - 8, align: col.align });
      });
      at += height + 4;
      doc.rect(left, at - 2, width, 0.5).fill(color.line);
      return at + 2;
    };

    let y = head(doc.y);
    // The sentence goes across the table: the first column may be a day, which would not read it.
    const sentences = (texts: readonly string[], each: number) => {
      doc.font('body').fontSize(each).fillColor(color.slate);
      for (const text of texts) {
        doc.text(text, left + 4, y, { width: width - 8 });
        y = doc.y + 2;
      }
    };
    if (table.rows.length === 0) {
      sentences([table.empty], 8.5);
      y += 4;
    }
    for (const row of table.rows) y = line(y, row, false);
    if (table.totals) y = line(y, table.totals, true);
    sentences(table.notes ?? [], 8);
    return y;
  }

  if (notes.length > 0) {
    doc.y += 6;
    doc.font('body').fontSize(8).fillColor(color.slate);
    for (const note of notes) doc.text(note, left, doc.y, { width });
  }

  // The small mark and the page number, on every page.
  const range = doc.bufferedPageRange();
  for (let page = range.start; page < range.start + range.count; page += 1) {
    doc.switchToPage(page);
    const bottom = doc.page.height - doc.page.margins.bottom + 12;
    // The foot is in the bottom margin, where pdfkit would begin a new page instead.
    doc.page.margins.bottom = 0;
    if (report.sample) stampSample(doc, 'display');
    doc.font('body').fontSize(7).fillColor(color['line-strong']);
    doc.text(`${report.title} · page ${page + 1} of ${range.count}`, left, bottom, {
      width: width / 2,
      lineBreak: false,
    });
    doc.text('Powered by Dip Ledger', left + width / 2, bottom, {
      width: width / 2,
      align: 'right',
      lineBreak: false,
    });
  }
  doc.end();
  return done;
}
