import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { formatNaira, formatQuantity, unitNameFor } from '@dip-ledger/domain';
import { color } from '@dip-ledger/ui';
import { logoSize, type ReportLogo } from '../reports/report-logo.js';
import { stampSample } from '../common/sample-stamp.js';

// INV-02, NFR-25: a purchase order as the PDF the supplier receives. It is the tenant's document: headed by
// the business's name, in the brand's colours and faces, with Dip Ledger only as a small "Powered by" mark.
// pdfkit (ADR 0022) embeds the brand faces as static TTFs made from the web's WOFF2 files (assets/fonts).

/** The size of the logo on a report, so that all papers of a business look alike. */
const LOGO_BOX = { width: 130, height: 42 };

const FONTS = fileURLToPath(new URL('../../assets/fonts/', import.meta.url));
const FACE = {
  display: `${FONTS}plus-jakarta-sans-700.ttf`,
  body: `${FONTS}inter-400.ttf`,
  bodyStrong: `${FONTS}inter-600.ttf`,
  figures: `${FONTS}ibm-plex-mono-500.ttf`,
} as const;

export interface PurchaseOrderDocument {
  businessName: string;
  /** ONB-05: made from sample data. */
  sample: boolean;
  businessAddress: string | null;
  businessTin: string | null;
  stationName: string;
  stationAddress: string | null;
  number: string;
  /** The day it was sent, or made when still a draft, as Africa/Lagos shows it. */
  dated: Date;
  expectedOn: string | null;
  status: string;
  supplier: {
    name: string;
    contactName: string | null;
    phone: string | null;
    email: string | null;
    address: string | null;
  };
  note: string | null;
  lines: {
    name: string;
    unitName: string;
    quantityMilli: bigint;
    unitCostKobo: bigint;
    totalKobo: bigint;
  }[];
  totalKobo: bigint;
  currency: 'symbol' | 'code';
}

const LAGOS_DAY = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

function dayOf(iso: string): string {
  return LAGOS_DAY.format(new Date(`${iso}T12:00:00Z`));
}

/** The order as PDF bytes, with the business's logo at the top right when it has one. */
export function purchaseOrderPdf(
  order: PurchaseOrderDocument,
  logo: ReportLogo | null = null,
): Promise<Buffer> {
  const money = (kobo: bigint) => `${order.currency === 'code' ? 'NGN ' : '₦'}${formatNaira(kobo)}`;
  const doc = new PDFDocument({
    size: 'A4',
    margin: 48,
    bufferPages: true,
    info: { Title: `${order.number} ${order.businessName}`, Author: order.businessName },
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

  // Header: the business, then the document's name and number.
  const drawn = logo ? logoSize(logo, LOGO_BOX) : null;
  if (logo && drawn) doc.image(logo.png, left + width - drawn.width, 48, drawn);
  const beside = { width: width - (drawn ? drawn.width + 16 : 0) };
  doc.font('display').fontSize(18).fillColor(color.ink).text(order.businessName, left, 48, beside);
  const details = [order.businessAddress, order.businessTin ? `TIN ${order.businessTin}` : null]
    .filter(Boolean)
    .join(' · ');
  if (details) doc.font('body').fontSize(9).fillColor(color.slate).text(details, beside);
  if (drawn) doc.y = Math.max(doc.y, 48 + drawn.height);
  doc.moveDown(0.8);
  doc.rect(left, doc.y, width, 2).fill(color.amber);
  doc.moveDown(0.8);

  const top = doc.y;
  doc.font('display').fontSize(14).fillColor(color.ink).text('Purchase order', left, top);
  doc
    .font('figures')
    .fontSize(12)
    .text(order.number, left, top + 20);
  const facts: [string, string][] = [
    ['Date', LAGOS_DAY.format(order.dated)],
    ['Expected', order.expectedOn ? dayOf(order.expectedOn) : 'Not set'],
    ['Deliver to', order.stationName],
  ];
  if (order.status === 'draft') facts.unshift(['Status', 'Draft']);
  if (order.status === 'cancelled') facts.unshift(['Status', 'Cancelled']);
  let y = top;
  for (const [label, value] of facts) {
    doc
      .font('body')
      .fontSize(9)
      .fillColor(color.slate)
      .text(label, left + width / 2, y, { width: 80 });
    doc
      .font('body-strong')
      .fillColor(color.ink)
      .text(value, left + width / 2 + 80, y, {
        width: width / 2 - 80,
      });
    y = doc.y + 2;
  }
  if (order.stationAddress) {
    doc
      .font('body')
      .fillColor(color.slate)
      .text(order.stationAddress, left + width / 2 + 80, y, {
        width: width / 2 - 80,
      });
    y = doc.y + 2;
  }

  // Supplier.
  doc.y = Math.max(y, top + 44) + 12;
  doc.font('body').fontSize(9).fillColor(color.slate).text('Supplier', left);
  doc.font('body-strong').fontSize(11).fillColor(color.ink).text(order.supplier.name);
  const contact = [order.supplier.contactName, order.supplier.phone, order.supplier.email]
    .filter(Boolean)
    .join(' · ');
  doc.font('body').fontSize(9).fillColor(color.slate);
  if (contact) doc.text(contact);
  if (order.supplier.address) doc.text(order.supplier.address);
  doc.moveDown(1);

  // Lines.
  const cols = {
    no: { x: left, w: 24 },
    item: { x: left + 24, w: width - 24 - 70 - 70 - 90 - 90 },
    qty: { x: left + width - 320, w: 70 },
    unit: { x: left + width - 250, w: 70 },
    cost: { x: left + width - 180, w: 90 },
    total: { x: left + width - 90, w: 90 },
  };
  const head = (yy: number) => {
    doc.rect(left, yy, width, 20).fill(color['ink-tint']);
    doc.font('body-strong').fontSize(8.5).fillColor(color.ink);
    doc.text('#', cols.no.x + 4, yy + 6, { width: cols.no.w - 4 });
    doc.text('Item', cols.item.x, yy + 6, { width: cols.item.w });
    doc.text('Quantity', cols.qty.x, yy + 6, { width: cols.qty.w, align: 'right' });
    doc.text('Unit', cols.unit.x + 8, yy + 6, { width: cols.unit.w - 8 });
    doc.text('Unit cost', cols.cost.x, yy + 6, { width: cols.cost.w, align: 'right' });
    doc.text('Amount', cols.total.x, yy + 6, { width: cols.total.w - 4, align: 'right' });
    return yy + 24;
  };
  y = head(doc.y);
  order.lines.forEach((line, index) => {
    const height = Math.max(
      doc.font('body').fontSize(9).heightOfString(line.name, { width: cols.item.w }),
      12,
    );
    if (y + height + 8 > doc.page.height - doc.page.margins.bottom - 60) {
      doc.addPage();
      y = head(doc.page.margins.top);
    }
    doc
      .font('body')
      .fontSize(9)
      .fillColor(color.slate)
      .text(String(index + 1), cols.no.x + 4, y, {
        width: cols.no.w - 4,
      });
    doc.fillColor(color.ink).text(line.name, cols.item.x, y, { width: cols.item.w });
    // "12 cartons", "1 carton" (CTO, 1 Jan 2027): the unit is named for the quantity beside it.
    doc.text(unitNameFor(line.quantityMilli, line.unitName), cols.unit.x + 8, y, {
      width: cols.unit.w - 8,
    });
    doc.font('figures').fontSize(9);
    doc.text(formatQuantity(line.quantityMilli), cols.qty.x, y, {
      width: cols.qty.w,
      align: 'right',
    });
    doc.text(money(line.unitCostKobo), cols.cost.x, y, { width: cols.cost.w, align: 'right' });
    doc.text(money(line.totalKobo), cols.total.x, y, { width: cols.total.w - 4, align: 'right' });
    y += height + 6;
    doc.rect(left, y - 3, width, 0.5).fill(color.line);
  });

  // Total.
  y += 6;
  doc
    .font('body-strong')
    .fontSize(10)
    .fillColor(color.ink)
    .text('Total', cols.cost.x - 60, y, {
      width: 150,
      align: 'right',
    });
  doc
    .font('figures')
    .fontSize(11)
    .text(money(order.totalKobo), cols.total.x - 30, y, {
      width: cols.total.w + 26,
      align: 'right',
    });
  doc
    .font('body')
    .fontSize(8)
    .fillColor(color.slate)
    .text('Costs include VAT.', left, y + 18);
  if (order.note) {
    doc.moveDown(1);
    doc.font('body').fontSize(9).fillColor(color.slate).text('Note', left);
    doc.fillColor(color.ink).text(order.note, { width });
  }

  // The small mark, on every page.
  const range = doc.bufferedPageRange();
  for (let page = range.start; page < range.start + range.count; page += 1) {
    doc.switchToPage(page);
    if (order.sample) stampSample(doc, 'display');
    const bottom = doc.page.height - doc.page.margins.bottom + 16;
    doc.font('body').fontSize(7).fillColor(color['line-strong']);
    doc.text(`${order.number} · page ${page + 1} of ${range.count}`, left, bottom, {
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
