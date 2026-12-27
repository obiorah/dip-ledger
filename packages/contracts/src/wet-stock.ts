import { z } from 'zod';

// WET-01 to WET-13 (P1.4): what a device uploads for wet stock. Field names are the synced columns'.
// Quantities are strings of digits in thousandths of the product's unit; millimetres are whole numbers.
// When each was made is the upload entry's createdAt, and who by its createdBy.

const id = z.guid('An id is missing');

/** What a dip was taken for (packages/db DIP_PURPOSES). Opening and closing dips make the day (WET-02). */
export const DIP_PURPOSE_VALUES = [
  'opening',
  'closing',
  'check',
  'delivery_before',
  'delivery_after',
  'transfer_before',
  'transfer_after',
] as const;
export type DipPurpose = (typeof DIP_PURPOSE_VALUES)[number];

/** A dip stick is at most a few metres long; 100 m keeps a typing slip out. */
export const MAX_DIP_MM = 100_000;

/** Whole millimetres. PowerSync sends an integer column as a number; the back office sends text. */
const millimetres = (message: string) =>
  z
    .union([z.number(), z.string().regex(/^\d{1,6}$/, message)])
    .transform((value) => Number(value))
    .refine((value) => Number.isSafeInteger(value) && value >= 0 && value <= MAX_DIP_MM, message);

/** WET-01: a row of `dips` from a device. The server works out the litres again (BR-WET-01). */
export const dipUpload = z
  .object({
    tank_id: id,
    purpose: z.enum(DIP_PURPOSE_VALUES, 'Choose what the dip is for'),
    dip_mm: millimetres('Type the dip in whole millimetres'),
    // PowerSync leaves empty columns out of an upload.
    water_mm: millimetres('Type the water in whole millimetres')
      .nullish()
      .transform((water) => water ?? null),
  })
  .refine((dip) => dip.water_mm === null || dip.water_mm <= dip.dip_mm, {
    message: 'The water can’t be higher than the dip',
    path: ['water_mm'],
  });
