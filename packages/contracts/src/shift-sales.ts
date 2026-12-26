import { z } from 'zod';
import { PAYMENT_METHODS, RECORDING_MODES, VOID_REASONS } from './shifts.js';

// SHF-15: a shift's sales, as GET /shifts/:shiftId/sales answers. Amounts are strings of kobo, quantities
// thousandths of the product's unit.

/** The most sales one page lists. */
export const SHIFT_SALES_PAGE = 100;

/** SHF-15: which page of a shift's sales, oldest first. */
export const shiftSalesQuery = z.object({
  /** How many sales to skip. */
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(SHIFT_SALES_PAGE),
});
export type ShiftSalesQuery = z.input<typeof shiftSalesQuery>;

/** Kobo or thousandths as a string of digits, as the API sends them. */
const digits = z.string().regex(/^-?\d{1,18}$/, 'Not a whole number');

/** One sale, voided ones kept in the list with their reason. */
export const shiftSaleItem = z.object({
  saleId: z.string(),
  soldAt: z.string(),
  /** Pump and nozzle, as "Pump 1 A". */
  nozzle: z.string(),
  productName: z.string(),
  unit: z.string(),
  quantityMilli: digits,
  amountKobo: digits,
  method: z.enum(PAYMENT_METHODS),
  reference: z.string().nullable(),
  voided: z
    .object({ reason: z.enum(VOID_REASONS), note: z.string().nullable(), at: z.string() })
    .nullable(),
});
export type ShiftSaleItem = z.infer<typeof shiftSaleItem>;

/** SHF-15: a shift's sales, as GET /shifts/:shiftId/sales answers. */
export const shiftSales = z.object({
  shift: z.object({
    shiftId: z.string(),
    stationId: z.string(),
    stationName: z.string(),
    tradingDay: z.string(),
    attendantName: z.string().nullable(),
    openedAt: z.string(),
    closedAt: z.string().nullable(),
    /** The shift's own recording mode decides what is shown. */
    mode: z.enum(RECORDING_MODES),
    status: z.enum(['open', 'pending_approval', 'closed', 'reopened']),
  }),
  /** An open shift: only what has synced so far. */
  soFar: z.boolean(),
  /**
   * Recorded sale by sale: what the sales add up to, voids left out. The sums cover the whole shift, not
   * the page. Null for a shift recorded as totals.
   */
  rungUp: z
    .object({
      rungUpKobo: digits,
      cashKobo: digits,
      cardKobo: digits,
      transferKobo: digits,
      /** Sales counted in the sums. */
      count: z.number().int(),
      voidedCount: z.number().int(),
    })
    .nullable(),
  /**
   * Recorded as totals: the totals by payment method of its latest count (cash as counted); null while
   * the shift is open, and for a shift recorded sale by sale.
   */
  declared: z.object({ cashKobo: digits, cardKobo: digits, transferKobo: digits }).nullable(),
  /** The value by the meters of its latest version; null while the shift is open. */
  metersKobo: digits.nullable(),
  /** This page; always empty for a shift recorded as totals. */
  sales: z.array(shiftSaleItem),
  /** The offset of the next page, or null on the last one. */
  nextOffset: z.number().int().nullable(),
});
export type ShiftSales = z.infer<typeof shiftSales>;
export type ShiftSalesTotals = NonNullable<ShiftSales['rungUp']>;
