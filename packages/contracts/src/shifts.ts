import { z } from 'zod';

// SHF-01 to SHF-06: what a device uploads for a shift, a fuel sale and a void. Field names are the synced
// columns'. Amounts and quantities are strings of digits: kobo, and thousandths of the product's unit.
// When each was made is the upload entry's createdAt, and who by its createdBy.

const id = z.guid('An id is missing');
const positive = z
  .string()
  .regex(/^\d{1,15}$/, 'Use a whole number')
  .transform((text) => BigInt(text))
  .refine((value) => value > 0n, 'Must be more than zero');
const meter = z
  .string()
  .regex(/^\d{1,12}(\.\d{1,2})?$/, 'Use a meter reading with at most 2 decimal places');
const note = z
  .string()
  .trim()
  .max(300)
  .nullish()
  .transform((text) => text || null);

export const RECORDING_MODES = ['per_transaction', 'totals'] as const;

/** SHF-03. 'account' comes with customer accounts (SHF-05, Phase 2). */
export const PAYMENT_METHODS = ['cash', 'card', 'transfer'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/**
 * BR-SHF-03, NFR-22: why an opening meter differs from the last closing one.
 * TODO(PRD-GAP): the PRD asks for fixed reason lists and doesn't give them, here or for voids.
 */
export const METER_MISMATCH_REASONS = [
  'last_reading_wrong',
  'sold_between_shifts',
  'pump_repaired',
  'other',
] as const;
export type MeterMismatchReason = (typeof METER_MISMATCH_REASONS)[number];

/** SHF-06, NFR-22: why a sale is voided. */
export const VOID_REASONS = [
  'wrong_amount',
  'wrong_nozzle',
  'wrong_method',
  'not_dispensed',
  'other',
] as const;
export type VoidReason = (typeof VOID_REASONS)[number];

/** SHF-01: one nozzle of an opening shift. */
export const shiftOpeningNozzle = z.object({
  nozzle_id: id,
  /** The last reading the device knew, shown before the person typed theirs. */
  previous_meter: meter,
  opening_meter: meter,
  reason: z.enum(METER_MISMATCH_REASONS).nullish(),
  note,
});
export type ShiftOpeningNozzle = z.input<typeof shiftOpeningNozzle>;

/** The `nozzles` column of an uploaded shift: JSON, so a shift and its nozzles arrive as one change. */
const openingNozzles = z
  .string()
  .max(20_000)
  .transform((text, context) => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      context.addIssue({ code: 'custom', message: 'The nozzles cannot be read' });
      return z.NEVER;
    }
  })
  .pipe(
    z
      .array(shiftOpeningNozzle)
      .min(1, 'Choose at least one nozzle')
      .max(50)
      .refine(
        (nozzles) => new Set(nozzles.map((nozzle) => nozzle.nozzle_id)).size === nozzles.length,
        'A nozzle is listed twice',
      ),
  );

/** SHF-01: a row of `shifts` from a device. */
export const shiftOpening = z.object({
  attendant_id: id,
  mode: z.enum(RECORDING_MODES),
  nozzles: openingNozzles,
});

/** SHF-03: a row of `fuel_sales` from a device. */
export const fuelSaleUpload = z.object({
  shift_id: id,
  nozzle_id: id,
  entered_as: z.enum(['litres', 'naira']),
  quantity_milli: positive,
  unit_price_kobo: positive,
  amount_kobo: positive,
  method: z.enum(PAYMENT_METHODS),
  reference: z
    .string()
    .trim()
    .max(100)
    .nullish()
    .transform((text) => text || null),
});

/** SHF-06: a row of `fuel_sale_voids` from a device. */
export const fuelSaleVoidUpload = z.object({
  sale_id: id,
  reason: z.enum(VOID_REASONS),
  note,
  /** The manager whose PIN was entered on the device. */
  approved_by: id.nullish(),
});
