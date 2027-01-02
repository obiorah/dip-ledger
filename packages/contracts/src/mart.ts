import { z } from 'zod';
import { OTHER_NEEDS_NOTE, terminalLabel } from './shifts.js';

// POS-01 to POS-14: what a device uploads for a till, a sale, a void, a return, a till close, a decision
// on a till difference and a receipt to email. Field names are the synced columns'. Amounts and
// quantities are strings of digits: kobo, and thousandths of the unit sold. When each was made is the
// upload entry's createdAt, and who by its createdBy. The server works out every total again.

const id = z.guid('An id is missing');
const positive = z
  .string()
  .regex(/^\d{1,15}$/, 'Use a whole number')
  .transform((text) => BigInt(text))
  .refine((value) => value > 0n, 'Must be more than zero');
/** Kobo, zero allowed. */
const amount = z
  .string()
  .regex(/^\d{1,15}$/, 'Use an amount of zero or more')
  .transform((text) => BigInt(text));
const note = z
  .string()
  .trim()
  .max(300)
  .nullish()
  .transform((text) => text || null);
const reference = z
  .string()
  .trim()
  .max(100)
  .nullish()
  .transform((text) => text || null);
const sequence = z.coerce.number().int().min(1).max(2_000_000_000);

/** A column that holds JSON text: the lists of a record arrive with it, as one change. */
const json = z
  .string()
  .max(60_000)
  .transform((text, context) => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      context.addIssue({ code: 'custom', message: 'A list in this record cannot be read' });
      return z.NEVER;
    }
  });
const otherHasNote = (entry: { reason: string; note: string | null }) =>
  entry.reason !== 'other' || entry.note !== null;
const eachIdOnce = (rows: readonly { id: string }[]) =>
  new Set(rows.map((row) => row.id)).size === rows.length;

/** POS-05: cash, card or transfer; customer account comes in Phase 2. */
export const TILL_METHODS = ['cash', 'card', 'transfer'] as const;
export type TillMethod = (typeof TILL_METHODS)[number];

/** POS-06: a price from the shelf; a manual price needs the catalogue permission (Phase 2: others). */
export const LINE_PRICE_SOURCES = ['retail', 'manual'] as const;

/**
 * POS-06: the code of a sale applied although its free item with fuel needs a look: its fuel sale had
 * already given one on a sale not voided, or was voided before it. Listed in "Needs attention".
 */
export const FREE_ITEM_TO_CHECK = 'FREE_ITEM_TO_CHECK';

/** POS-09, NFR-22: why a sale is voided. Ends with "other", which needs a typed reason. */
export const TILL_VOID_REASONS = ['mistake', 'customer_left', 'payment_failed', 'other'] as const;
/** POS-09, NFR-22: why goods came back. */
export const TILL_RETURN_REASONS = [
  'faulty',
  'wrong_item',
  'changed_mind',
  'expired',
  'other',
] as const;
export const RETURN_CONDITIONS = ['saleable', 'damaged'] as const;

/** POS-01: a row of `till_sessions` from a device. */
export const tillOpening = z.object({
  cashier_id: id,
  opening_float_kobo: amount,
  /** POS-12: a forecourt till, of the attendant's own open shift; left out for a mart till. */
  shift_id: id.nullish().transform((value) => value ?? null),
});

/** POS-03: one line of a sale as rung up. */
export const martSaleLineUpload = z.object({
  id,
  product_id: id,
  /** The pack sold, or null for the base unit. */
  unit_id: id.nullish().transform((value) => value ?? null),
  quantity_milli: positive,
  unit_price_kobo: amount,
  price_source: z.enum(LINE_PRICE_SOURCES),
  line_discount_kobo: amount,
  promotion_id: id.nullish().transform((value) => value ?? null),
  fuel_sale_id: id.nullish().transform((value) => value ?? null),
});
export type MartSaleLineUpload = z.input<typeof martSaleLineUpload>;

/** POS-05: one payment. */
export const martSalePaymentUpload = z.object({
  id,
  method: z.enum(TILL_METHODS),
  amount_kobo: positive,
  tendered_kobo: amount.nullish().transform((value) => value ?? null),
  reference,
});
export type MartSalePaymentUpload = z.input<typeof martSalePaymentUpload>;

/** POS-02 to POS-08: a row of `mart_sales` from a device, its lines and payments with it. */
export const martSaleUpload = z.object({
  till_session_id: id,
  receipt_no: z
    .string()
    .regex(/^[A-Z0-9]{1,12}-\d{1,9}-\d{1,10}$/, 'A receipt number is not right'),
  receipt_seq: sequence,
  sale_discount_kobo: amount,
  /** What the device charged, checked against the server's own sum. */
  total_kobo: amount,
  approved_by: id.nullish().transform((value) => value ?? null),
  lines: json.pipe(
    z.array(martSaleLineUpload).min(1, 'A sale needs an item').max(200).refine(eachIdOnce),
  ),
  payments: json.pipe(
    // POS-06: none only for a ₦0 sale of free items; the server checks they add up to the total.
    z.array(martSalePaymentUpload).max(10).refine(eachIdOnce),
  ),
});

/** POS-09: a row of `mart_sale_voids` from a device. */
export const martSaleVoidUpload = z
  .object({
    till_session_id: id,
    sale_id: id,
    reason: z.enum(TILL_VOID_REASONS),
    note,
    approved_by: id.nullish().transform((value) => value ?? null),
  })
  .refine(otherHasNote, { path: ['note'], error: OTHER_NEEDS_NOTE });

/** POS-09: one returned line. */
export const martReturnLineUpload = z.object({
  id,
  sale_line_id: id,
  quantity_milli: positive,
  condition: z.enum(RETURN_CONDITIONS),
});
export type MartReturnLineUpload = z.input<typeof martReturnLineUpload>;

/** POS-09: a row of `mart_returns` from a device, its lines with it. */
export const martReturnUpload = z
  .object({
    till_session_id: id,
    sale_id: id,
    reason: z.enum(TILL_RETURN_REASONS),
    note,
    refund_method: z.enum(TILL_METHODS),
    /** What the device paid out, checked against the server's own sum. */
    refund_kobo: amount,
    approved_by: id.nullish().transform((value) => value ?? null),
    lines: json.pipe(
      z.array(martReturnLineUpload).min(1, 'Choose what came back').max(200).refine(eachIdOnce),
    ),
  })
  .refine(otherHasNote, { path: ['note'], error: OTHER_NEEDS_NOTE });

/** POS-11: the notes counted, or only the total in coins_kobo. */
export const tillCashCount = z.object({
  notes: z.record(z.string().regex(/^\d{1,4}$/), z.number().int().min(0).max(100_000)),
  coins_kobo: amount,
});

/** POS-11: a row of `till_closings` from a device. */
export const tillClosingUpload = z.object({
  till_session_id: id,
  attempt: sequence,
  declared_cash_kobo: amount,
  cash_count: json
    .pipe(tillCashCount)
    .nullish()
    .transform((value) => value ?? null),
  /**
   * PRD-GAPS No. 112 (ADR 0038): the end-of-day total of each card terminal the till used. Null when the cashier had
   * none to give, and from a phone of before 0.3.0: "not entered", never 0.
   */
  terminals: json
    .pipe(z.array(z.object({ label: terminalLabel, total_kobo: amount })).max(20))
    .nullish()
    .transform((value) => value ?? null),
});

/** POS-11: a row of `till_decisions` from a device. */
export const tillDecisionUpload = z.object({
  till_session_id: id,
  closing_id: id,
  decision: z.enum(['accept', 'recount']),
  comment: z.string().trim().min(1, 'Say why').max(300),
});

/** POS-07: a row of `receipt_emails` from a device. */
export const receiptEmailUpload = z.object({
  sale_id: id,
  email: z.email('Type an email address').max(254),
});

/**
 * POS-08, BR-MRT-06: what the sync token tells a station device about its till: its own code (the middle
 * of a receipt number), the last receipt sequence the server has from it (so a reinstalled app does not
 * repeat one) and the VAT rates with their start dates.
 */
export const tillDeviceInfo = z.object({
  deviceCode: z.number().int().min(1),
  lastReceiptSeq: z.number().int().min(1).nullable(),
  vatRates: z.array(z.object({ rateBp: z.number().int().min(0), effectiveAt: z.iso.datetime() })),
});
export type TillDeviceInfo = z.infer<typeof tillDeviceInfo>;

/**
 * POS-04: a cashier allowed to (product.catalogue.manage) links a barcode the till did not know to the
 * item they picked. Uploaded from the device's barcode_links table; the server adds it to barcodes.
 */
export const barcodeLinkUpload = z.object({
  product_id: id,
  code: z
    .string()
    .trim()
    .regex(/^[^\s;]{1,60}$/, 'Not a barcode'),
});
