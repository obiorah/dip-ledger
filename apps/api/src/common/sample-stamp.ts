import type PDFDocument from 'pdfkit';
import { color } from '@dip-ledger/ui';

/** ONB-05 (ADR 0034): what a file made from sample data says about itself. */
export const SAMPLE_MARK = 'SAMPLE: nothing here is real';

/** "SAMPLE" across the page that is open, pale enough to read the figures through it. */
export function stampSample(doc: InstanceType<typeof PDFDocument>, face: string): void {
  const { width, height } = doc.page;
  doc.save();
  doc.rotate(-35, { origin: [width / 2, height / 2] });
  doc.font(face).fontSize(120).fillColor(color.slate, 0.16);
  doc.text('SAMPLE', 0, height / 2 - 70, { width, align: 'center', lineBreak: false });
  doc.restore();
  doc.fillOpacity(1);
}
