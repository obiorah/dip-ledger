import { create } from 'qrcode/lib/core/qrcode';
import type { PaperWidth } from '@dip-ledger/domain';

// POS-09: the QR code at the foot of a receipt, and what the till takes from a scanned one. It holds the
// receipt number and nothing else: no name, amount or phone number. Pure: no camera and no Bluetooth here.

/** As receipts are numbered (POS-08): station, device and sequence, in capitals. */
const RECEIPT_NO = /^[A-Z0-9]{1,12}-\d{1,9}-\d{1,10}$/;

/** The receipt number in a scanned code, or null when the code is something else, such as a link. */
export function scannedReceiptNo(text: string): string | null {
  const wanted = text.trim().toUpperCase();
  return RECEIPT_NO.test(wanted) ? wanted : null;
}

/** Dots across the paper at 203 dpi, as every 58 mm and 80 mm printer has at least. */
const PAPER_DOTS: Record<PaperWidth, number> = { 58: 384, 80: 576 };
/** A module of 0.75 mm: a phone reads it from 15 cm, faded print too. */
const DOTS_PER_MODULE = 6;
/** The white a reader needs around the code. */
const QUIET = 4;

/**
 * The code as printer raster (GS v 0), the command the logo uses too: every printer draws it, where few cheap
 * ones have a QR command of their own. The white on its left puts it in the middle, whatever the printer does
 * with its alignment.
 */
export function receiptQrBytes(receiptNo: string, paper: PaperWidth): Uint8Array {
  const { modules } = create(receiptNo, { errorCorrectionLevel: 'M' });
  const dots = (modules.size + 2 * QUIET) * DOTS_PER_MODULE;
  const left = Math.floor((PAPER_DOTS[paper] - dots) / 2);
  const width = Math.ceil((left + dots) / 8);
  const out = new Uint8Array(8 + width * dots);
  out.set([0x1d, 0x76, 0x30, 0x00, width & 255, width >> 8, dots & 255, dots >> 8]);
  for (let y = 0; y < dots; y += 1) {
    const row = Math.floor(y / DOTS_PER_MODULE) - QUIET;
    if (row < 0 || row >= modules.size) continue;
    for (let x = 0; x < modules.size * DOTS_PER_MODULE; x += 1) {
      if (!modules.data[row * modules.size + Math.floor(x / DOTS_PER_MODULE)]) continue;
      const dot = left + QUIET * DOTS_PER_MODULE + x;
      const at = 8 + y * width + (dot >> 3);
      out[at] = out[at]! | (0x80 >> (dot & 7));
    }
  }
  return out;
}
