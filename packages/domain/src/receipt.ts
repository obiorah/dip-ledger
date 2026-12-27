// POS-07, POS-13, NFR-25: what a mart receipt says, laid out in fixed-width columns. The station prints it
// (58 mm paper takes 32 characters, 80 mm takes 48) and the worker emails the same text. No I/O here: the
// printer's bytes are made on the station from these lines.

import { formatNaira, formatQuantity } from './money.js';
import { type TillPaymentMethod } from './mart.js';

const LAGOS_OFFSET_MS = 60 * 60 * 1000;

/** Characters on a line: 58 mm and 80 mm thermal paper in the printer's standard font. */
export const RECEIPT_COLUMNS = { 58: 32, 80: 48 } as const;
export type PaperWidth = keyof typeof RECEIPT_COLUMNS;

export interface ReceiptItem {
  name: string;
  unitName: string;
  quantityMilli: bigint;
  unitPriceKobo: bigint;
  grossKobo: bigint;
  /** The line's own discount and its share of the sale discount. */
  discountKobo: bigint;
  netKobo: bigint;
  /** 0 when the item is zero-rated or exempt: it shows no VAT (BR-MRT-06). */
  vatRateBp: number;
  vatKobo: bigint;
  /** A free item given by a promotion. */
  promotion?: string | null;
}

export interface ReceiptPayment {
  method: TillPaymentMethod;
  amountKobo: bigint;
  /** Cash only: what was handed over. */
  tenderedKobo?: bigint | null;
}

export interface ReceiptData {
  businessName: string;
  address?: string | null;
  tin?: string | null;
  stationName: string;
  receiptNo: string;
  soldAt: Date;
  cashierName: string;
  items: readonly ReceiptItem[];
  grossKobo: bigint;
  discountKobo: bigint;
  totalKobo: bigint;
  vatKobo: bigint;
  payments: readonly ReceiptPayment[];
  /** PLT-14: the tenant's receipt footer. */
  footer?: string | null;
  /** POS-07: printed again later. */
  reprint?: boolean;
}

export interface ReceiptLine {
  text: string;
  align: 'left' | 'center';
  bold?: boolean;
  /** Twice the height, for the business name and the total. */
  large?: boolean;
}

export interface ReceiptOptions {
  columns: number;
  /**
   * 'code' writes NGN 1,250.00. A thermal printer's built-in fonts have no ₦, so a printout always uses
   * it; an email follows the tenant's currency display (PLT-14).
   */
  currency: 'symbol' | 'code';
}

const METHOD_NAMES: Record<TillPaymentMethod, string> = {
  cash: 'Cash',
  card: 'Card',
  transfer: 'Transfer',
};

function money(kobo: bigint, currency: ReceiptOptions['currency']): string {
  const sign = kobo < 0n ? '-' : '';
  const figure = formatNaira(kobo < 0n ? -kobo : kobo);
  return currency === 'code' ? `${sign}NGN ${figure}` : `${sign}₦${figure}`;
}

/** A VAT rate in basis points as a percentage: 750 → "7.5%". */
export function vatRateText(rateBp: number): string {
  const whole = Math.floor(rateBp / 100);
  const rest = String(rateBp % 100)
    .padStart(2, '0')
    .replace(/0+$/, '');
  return `${whole}${rest ? `.${rest}` : ''}%`;
}

/** "27 Dec 2026, 2:05 pm", in Lagos time, as the app writes times everywhere else. */
export function receiptTime(at: Date): string {
  const lagos = new Date(at.getTime() + LAGOS_OFFSET_MS);
  const month = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ][lagos.getUTCMonth()]!;
  const hours = lagos.getUTCHours();
  const minutes = String(lagos.getUTCMinutes()).padStart(2, '0');
  const clock = `${hours % 12 === 0 ? 12 : hours % 12}:${minutes} ${hours < 12 ? 'am' : 'pm'}`;
  return `${lagos.getUTCDate()} ${month} ${lagos.getUTCFullYear()}, ${clock}`;
}

/** Breaks text into lines of at most `columns`, at spaces where it can. */
export function wrapText(text: string, columns: number): string[] {
  const out: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      let rest = word;
      while (rest.length > columns) {
        if (line) {
          out.push(line);
          line = '';
        }
        out.push(rest.slice(0, columns));
        rest = rest.slice(columns);
      }
      if (!line) line = rest;
      else if (line.length + 1 + rest.length <= columns) line += ` ${rest}`;
      else {
        out.push(line);
        line = rest;
      }
    }
    out.push(line);
  }
  return out;
}

/**
 * Text on the left and a figure on the right of one line. When both do not fit, the text takes lines of
 * its own and the figure goes on the last, at the right.
 */
export function rowText(left: string, right: string, columns: number): string[] {
  if (left.length + 1 + right.length <= columns) {
    return [left + ' '.repeat(columns - left.length - right.length) + right];
  }
  const lines = wrapText(left, columns);
  const last = lines[lines.length - 1]!;
  if (last.length + 1 + right.length <= columns) {
    lines[lines.length - 1] = last + ' '.repeat(columns - last.length - right.length) + right;
    return lines;
  }
  return [...lines, right.padStart(columns)];
}

/**
 * POS-07, POS-13, BR-MRT-06: the receipt, top to bottom. It is headed by the business (NFR-25), then the
 * station, receipt number, time and cashier; each item with its discount; the totals; the VAT inside them
 * by rate (zero-rated and exempt items add none); the payments and change; the footer; and a small
 * "Powered by" mark.
 */
export function receiptLayout(data: ReceiptData, options: ReceiptOptions): ReceiptLine[] {
  const { columns, currency } = options;
  const out: ReceiptLine[] = [];
  const centre = (text: string, extra: Partial<ReceiptLine> = {}) => {
    for (const line of wrapText(text, extra.large ? Math.floor(columns / 2) : columns)) {
      out.push({ text: line, align: 'center', ...extra });
    }
  };
  const left = (text: string, extra: Partial<ReceiptLine> = {}) => {
    for (const line of wrapText(text, columns)) out.push({ text: line, align: 'left', ...extra });
  };
  const row = (label: string, value: string, extra: Partial<ReceiptLine> = {}) => {
    for (const line of rowText(label, value, columns))
      out.push({ text: line, align: 'left', ...extra });
  };
  const rule = () => out.push({ text: '-'.repeat(columns), align: 'left' });

  centre(data.businessName, { bold: true, large: true });
  if (data.address) centre(data.address);
  if (data.tin) centre(`TIN ${data.tin}`);
  centre(data.stationName);
  if (data.reprint) centre('REPRINT', { bold: true });
  rule();
  row('Receipt', data.receiptNo);
  row('Date', receiptTime(data.soldAt));
  row('Cashier', data.cashierName);
  rule();

  for (const item of data.items) {
    left(item.name);
    const unit = item.unitName ? ` ${item.unitName}` : '';
    row(
      `  ${formatQuantity(item.quantityMilli)}${unit} x ${formatNaira(item.unitPriceKobo)}`,
      formatNaira(item.grossKobo),
    );
    if (item.promotion) row(`  ${item.promotion}`, '');
    if (item.discountKobo > 0n) row('  Discount', `-${formatNaira(item.discountKobo)}`);
  }
  rule();

  if (data.discountKobo > 0n) {
    row('Subtotal', money(data.grossKobo, currency));
    row('Discount', money(-data.discountKobo, currency));
  }
  row('TOTAL', money(data.totalKobo, currency), { bold: true });

  const byRate = new Map<number, { netKobo: bigint; vatKobo: bigint }>();
  for (const item of data.items) {
    if (item.vatRateBp <= 0) continue;
    const seen = byRate.get(item.vatRateBp) ?? { netKobo: 0n, vatKobo: 0n };
    seen.netKobo += item.netKobo;
    seen.vatKobo += item.vatKobo;
    byRate.set(item.vatRateBp, seen);
  }
  const rates = [...byRate.keys()].sort((a, b) => a - b);
  if (rates.length === 0) row('VAT', money(0n, currency));
  for (const rate of rates) {
    row(`VAT ${vatRateText(rate)} included`, money(byRate.get(rate)!.vatKobo, currency));
  }
  rule();

  let changeKobo = 0n;
  for (const payment of data.payments) {
    row(METHOD_NAMES[payment.method], money(payment.amountKobo, currency));
    if (payment.method === 'cash' && payment.tenderedKobo != null) {
      if (payment.tenderedKobo > payment.amountKobo) {
        row('  Tendered', money(payment.tenderedKobo, currency));
        changeKobo += payment.tenderedKobo - payment.amountKobo;
      }
    }
  }
  if (changeKobo > 0n) row('Change', money(changeKobo, currency), { bold: true });
  rule();

  if (data.footer) centre(data.footer);
  centre('Powered by Dip Ledger');
  return out;
}

/** The receipt as plain text, for an email: each line as it prints, centred lines padded. */
export function receiptPlainText(lines: readonly ReceiptLine[], columns: number): string {
  return lines
    .map((line) => {
      if (line.align !== 'center') return line.text;
      const pad = Math.max(0, Math.floor((columns - line.text.length) / 2));
      return ' '.repeat(pad) + line.text;
    })
    .join('\n');
}
