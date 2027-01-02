// POS-07: a receipt as ESC/POS bytes for a 58 mm or 80 mm thermal printer. Pure: no Bluetooth here
// (printer.ts sends the bytes). Only the commands every ESC/POS printer takes are used.

import type { ReceiptLine } from '@dip-ledger/domain';

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

export const ESCPOS = {
  init: [ESC, 0x40],
  /** Code page 0, PC437: plain ASCII is the same in every printer's default page. */
  codePage: [ESC, 0x74, 0x00],
  alignLeft: [ESC, 0x61, 0x00],
  alignCentre: [ESC, 0x61, 0x01],
  boldOn: [ESC, 0x45, 0x01],
  boldOff: [ESC, 0x45, 0x00],
  /** Twice the width and height. */
  large: [GS, 0x21, 0x11],
  normal: [GS, 0x21, 0x00],
  /** Feeds n lines. */
  feed: (lines: number) => [ESC, 0x64, lines],
  /** Feeds to the cutter and cuts part-way; a printer without a cutter ignores it. */
  cut: [GS, 0x56, 0x42, 0x00],
} as const;

/**
 * What a printer's built-in font can show: ASCII. Accents are dropped (é → e), the naira sign becomes N
 * (the layout already writes NGN for amounts) and anything else becomes ?, one character for one, so the
 * columns stay where the layout put them.
 */
export function printableText(text: string): string {
  let out = '';
  for (const char of text) {
    if (char === '₦') {
      out += 'N';
      continue;
    }
    const plain = char.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const code = plain.charCodeAt(0);
    out += plain.length === 1 && code >= 0x20 && code < 0x7f ? plain : '?';
  }
  return out;
}

export interface EscposOptions {
  /**
   * The tenant's logo already in printer raster bytes (GS v 0), made once when the printer was set up.
   * Printed first, centred.
   */
  logo?: Uint8Array | null;
  /** POS-09: a QR code in printer raster bytes, printed last. */
  qr?: Uint8Array | null;
  /** Blank lines before the cut. */
  feedLines?: number;
}

/** POS-07: the bytes for one receipt. */
export function receiptBytes(
  lines: readonly ReceiptLine[],
  options: EscposOptions = {},
): Uint8Array {
  const out: number[] = [...ESCPOS.init, ...ESCPOS.codePage];
  if (options.logo && options.logo.length > 0) {
    out.push(...ESCPOS.alignCentre);
    for (const byte of options.logo) out.push(byte);
    out.push(LF);
  }
  let align: ReceiptLine['align'] | null = null;
  for (const line of lines) {
    if (line.align !== align) {
      out.push(...(line.align === 'center' ? ESCPOS.alignCentre : ESCPOS.alignLeft));
      align = line.align;
    }
    if (line.bold) out.push(...ESCPOS.boldOn);
    if (line.large) out.push(...ESCPOS.large);
    for (const char of printableText(line.text)) out.push(char.charCodeAt(0));
    if (line.large) out.push(...ESCPOS.normal);
    if (line.bold) out.push(...ESCPOS.boldOff);
    out.push(LF);
  }
  if (options.qr) {
    out.push(...ESCPOS.alignLeft);
    for (const byte of options.qr) out.push(byte);
  }
  out.push(...ESCPOS.alignLeft, ...ESCPOS.feed(options.feedLines ?? 4), ...ESCPOS.cut);
  return Uint8Array.from(out);
}
