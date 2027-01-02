import {
  RECEIPT_COLUMNS,
  receiptLayout,
  type PaperWidth,
  type ReceiptData,
} from '@dip-ledger/domain';
import { receiptBytes } from './escpos';
import { receiptQrBytes } from './receipt-qr';

// POS-07 (ADR 0020): the Bluetooth receipt printer behind an interface. The native module is loaded only
// when the till first needs a printer, so the app still opens on a build without it ("This needs the new
// app"). The receipt's bytes are made in escpos.ts, which is pure and tested.

export interface PairedPrinter {
  name: string;
  address: string;
}

/** What the till needs from a printer library; tests give their own. */
export interface ReceiptPrinter {
  /** Asks for the Bluetooth permission, then lists the printers paired in Android's settings. */
  paired(): Promise<PairedPrinter[]>;
  /** Connects if needed and sends the bytes; throws when they did not go. */
  print(address: string, bytes: Uint8Array): Promise<void>;
  /** The logo as the printer's raster bytes, from a PNG or JPEG as base64. */
  rasterLogo(imageBase64: string, paper: PaperWidth): Promise<Uint8Array>;
  /** Opens Android's Bluetooth settings, to pair a printer. */
  openSettings(): Promise<void>;
}

/** The printer this phone uses, as kept in till_printer. */
export interface PrinterChoice {
  address: string;
  name: string;
  paper: PaperWidth;
  /** The logo's raster bytes for this paper, base64; null until it was made ready online. */
  logo: string | null;
}

type Kuka = typeof import('@kuka-printer/escpos');

let loaded: ReceiptPrinter | null | undefined;

/** The phone's printer library, or null on a build without it. */
export function loadPrinter(): ReceiptPrinter | null {
  if (loaded !== undefined) return loaded;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const kuka = require('@kuka-printer/escpos') as Kuka;
    loaded = kuka.KukaPrinter.isAvailable() ? kukaPrinter(kuka) : null;
  } catch {
    loaded = null;
  }
  return loaded;
}

function kukaPrinter({ KukaPrinter }: Kuka): ReceiptPrinter {
  return {
    async paired() {
      if (!(await KukaPrinter.requestPermissions())) throw new Error('permission');
      const devices = await KukaPrinter.getPairedDevices();
      return devices.map((device) => ({ name: device.name || device.mac, address: device.mac }));
    },
    async print(address, bytes) {
      if (!(await KukaPrinter.connect(address))) throw new Error('not connected');
      const sent = await KukaPrinter.writeRawBytes(bytes, {
        speed: 'normal',
        autoReconnectMac: address,
      });
      if (!sent) throw new Error('not sent');
    },
    rasterLogo(imageBase64, paper) {
      return KukaPrinter.encodeImageBase64(imageBase64, {
        paper: paper === 80 ? '80mm' : '58mm',
        // About a third of the paper: a logo, not a poster.
        maxWidthPx: paper === 80 ? 256 : 192,
        align: 'center',
      });
    },
    async openSettings() {
      await KukaPrinter.openBluetoothSettings();
    },
  };
}

/** A printout always writes NGN: a thermal printer's own fonts have no ₦ (POS-07). */
export function printableReceipt(data: ReceiptData, choice: PrinterChoice): Uint8Array {
  const lines = receiptLayout(data, { columns: RECEIPT_COLUMNS[choice.paper], currency: 'code' });
  return receiptBytes(lines, {
    logo: choice.logo ? base64ToBytes(choice.logo) : null,
    // POS-09: a return finds the sale by it.
    qr: receiptQrBytes(data.receiptNo, choice.paper),
  });
}

/** POS-07: prints a receipt; throws when it did not print. A sale never waits for this. */
export async function printReceipt(
  printer: ReceiptPrinter,
  choice: PrinterChoice,
  data: ReceiptData,
): Promise<void> {
  await printer.print(choice.address, printableReceipt(data, choice));
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Base64 without the library, so the logo kept in SQLite reads back on any build. */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += ALPHABET[a >> 2];
    out += ALPHABET[((a & 3) << 4) | ((b ?? 0) >> 4)];
    out += b === undefined ? '=' : ALPHABET[((b & 15) << 2) | ((c ?? 0) >> 6)];
    out += c === undefined ? '=' : ALPHABET[c & 63];
  }
  return out;
}

export function base64ToBytes(text: string): Uint8Array {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let bits = 0;
  let value = 0;
  let index = 0;
  for (const char of clean) {
    value = (value << 6) | ALPHABET.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[index++] = (value >> bits) & 255;
    }
  }
  return out.subarray(0, index);
}
