import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import type { billingInvoices } from '@dip-ledger/db';
import { formatNaira, rcText, showPhone } from '@dip-ledger/domain';
import { color } from '@dip-ledger/ui';
import { periodText } from './billing.service.js';

// BIL-07: Dip Ledger's invoice for a payment, as a PDF (pdfkit, ADR 0022).

const FONTS = fileURLToPath(new URL('../../assets/fonts/', import.meta.url));
const FACES = {
  display: 'plus-jakarta-sans-700.ttf',
  body: 'inter-400.ttf',
  strong: 'inter-600.ttf',
  figures: 'ibm-plex-mono-500.ttf',
} as const;

type Invoice = typeof billingInvoices.$inferSelect;

export const invoiceNumber = (number: bigint) => `DL-${String(number).padStart(6, '0')}`;

const DAY = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

export function invoicePdf(invoice: Invoice): Promise<Buffer> {
  const number = invoiceNumber(invoice.number);
  const money = (kobo: bigint) => (kobo < 0n ? `−₦${formatNaira(-kobo)}` : `₦${formatNaira(kobo)}`);
  const doc = new PDFDocument({
    size: 'A4',
    margin: 48,
    info: { Title: `Invoice ${number}`, Author: invoice.seller.name },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  for (const [name, file] of Object.entries(FACES)) doc.registerFont(name, `${FONTS}${file}`);

  const left = doc.page.margins.left;
  const width = doc.page.width - left * 2;
  const half = width / 2 - 12;

  doc.font('display').fontSize(22).fillColor(color.ink).text('Invoice', left, 48);
  doc
    .font('figures')
    .fontSize(12)
    .text(number, left + width / 2, 54, { width: width / 2, align: 'right' });
  doc.rect(left, 82, width, 2).fill(color.amber);

  const party = (title: string, x: number, lines: (string | null | undefined)[]) => {
    doc.font('body').fontSize(9).fillColor(color.slate).text(title, x, 100, { width: half });
    const [name, ...rest] = lines;
    doc.font('strong').fontSize(11).fillColor(color.ink).text(name!, { width: half });
    doc.font('body').fontSize(9).fillColor(color.slate);
    for (const line of rest) if (line) doc.text(line, { width: half });
    return doc.y;
  };
  const { seller, buyer } = invoice;
  const y1 = party('From', left, [
    seller.name,
    seller.address,
    seller.tin && `TIN ${seller.tin}`,
    seller.phone && showPhone(seller.phone),
    seller.email,
  ]);
  const y2 = party('To', left + width / 2 + 12, [
    buyer.name,
    buyer.address,
    buyer.rcNumber && rcText(buyer.rcNumber),
    buyer.tin && `TIN ${buyer.tin}`,
  ]);

  let y = Math.max(y1, y2) + 16;
  const facts = [
    ['Paid on', DAY.format(invoice.paidAt)],
    ['Period', periodText(invoice.periodStartsAt, invoice.periodEndsAt)],
  ] as const;
  for (const [label, value] of facts) {
    doc.font('body').fontSize(9).fillColor(color.slate).text(label, left, y, { width: 80 });
    doc
      .font('strong')
      .fillColor(color.ink)
      .text(value, left + 80, y, { width: width - 80 });
    y = doc.y + 2;
  }

  y += 14;
  doc.rect(left, y, width, 20).fill(color['ink-tint']);
  doc
    .font('strong')
    .fontSize(8.5)
    .fillColor(color.ink)
    .text('Description', left + 6, y + 6);
  doc.text('Amount', left, y + 6, { width: width - 6, align: 'right' });
  y += 28;
  const row = (label: string, kobo: bigint, face: 'body' | 'strong') => {
    doc.font(face).fontSize(9.5).fillColor(color.ink);
    doc.text(label, left + 6, y, { width: width - 150 });
    const bottom = doc.y;
    doc.font('figures').text(money(kobo), left, y, { width: width - 6, align: 'right' });
    y = Math.max(bottom, doc.y) + 6;
  };
  for (const line of invoice.lines) row(line.label, BigInt(line.amountKobo), 'body');
  doc.rect(left, y, width, 0.5).fill(color['line-strong']);
  y += 8;
  row('Total before VAT', invoice.netKobo, 'body');
  row(`VAT ${invoice.vatRateBp / 100}%`, invoice.vatKobo, 'body');
  row('Total paid', invoice.totalKobo, 'strong');

  doc.end();
  return done;
}
