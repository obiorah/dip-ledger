import { z } from 'zod';
import { RECORDING_MODES } from './shifts.js';

// SET-01 to SET-14: station setup, the catalogue and prices. Amounts and quantities travel as strings
// of digits (kobo, or thousandths of the product's unit), because JSON numbers are floating point.

/** A whole number as digits, read as a bigint. */
const digits = z
  .string()
  .regex(/^\d{1,15}$/, 'Use a whole number')
  .transform((text) => BigInt(text));
const positive = digits.refine((value) => value > 0n, 'Must be more than zero');
const name = (max = 80) => z.string().trim().min(1).max(max);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((text) => text || null);
const meter = z
  .string()
  .trim()
  .regex(/^\d{1,12}(\.\d{1,2})?$/, 'Use a meter reading with at most 2 decimal places');
const degrees = (limit: number) =>
  z
    .string()
    .trim()
    .regex(/^-?\d{1,3}(\.\d{1,6})?$/, 'Use degrees with at most 6 decimal places')
    .refine((text) => Math.abs(Number(text)) <= limit, `Must be between -${limit} and ${limit}`);

const stationFields = {
  name: name(),
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9-]{1,10}$/, 'Use 1 to 10 letters, digits or dashes'),
  address: name(500),
  state: name(60),
  lga: name(60),
  /** Degrees; both or neither. */
  gps: z.object({ latitude: degrees(90), longitude: degrees(180) }).nullable(),
  nmdpraLicenceNo: optionalText(60),
  /** BR-SHF-11: applies to shifts opened after the change. */
  recordingMode: z.enum(RECORDING_MODES),
};

/** SET-01. */
export const createStationInput = z.strictObject({
  ...stationFields,
  gps: stationFields.gps.default(null),
  nmdpraLicenceNo: stationFields.nmdpraLicenceNo.default(null),
  recordingMode: stationFields.recordingMode.default('per_transaction'),
});
export type CreateStationInput = z.input<typeof createStationInput>;

/** SET-01, SET-14: only what changes. `archived` takes it out of use or puts it back. */
export const updateStationInput = z
  .strictObject({ ...stationFields, archived: z.boolean() })
  .partial();
export type UpdateStationInput = z.input<typeof updateStationInput>;

const tankFields = {
  name: name(),
  capacityMilli: positive,
  /** The low-level alert: a quantity, a percentage of capacity, or none. */
  lowLevel: z
    .union([
      z.strictObject({ milli: digits }),
      z.strictObject({ percent: z.number().int().min(1).max(100) }),
    ])
    .nullable(),
  deadStockMilli: digits,
};

/** SET-03. */
export const createTankInput = z.strictObject({
  ...tankFields,
  productId: z.uuid(),
  lowLevel: tankFields.lowLevel.default(null),
  deadStockMilli: tankFields.deadStockMilli.default(0n),
});
export type CreateTankInput = z.input<typeof createTankInput>;
export const updateTankInput = z.strictObject({ ...tankFields, archived: z.boolean() }).partial();
export type UpdateTankInput = z.input<typeof updateTankInput>;

/** SET-03: the whole chart; it replaces the one before. */
export const setCalibrationInput = z.strictObject({
  rows: z
    .array(z.strictObject({ dipMm: z.number().int().min(0).max(999_999), volumeMilli: digits }))
    .max(5000),
});
export type SetCalibrationInput = z.input<typeof setCalibrationInput>;

/** SET-04, SET-05: the starting meter is given here and nowhere else. */
export const createNozzleInput = z.strictObject({
  name: name(),
  tankId: z.uuid(),
  startingMeter: meter,
});
export type CreateNozzleInput = z.input<typeof createNozzleInput>;
export const updateNozzleInput = z
  .strictObject({ name: name(), tankId: z.uuid(), archived: z.boolean() })
  .partial();
export type UpdateNozzleInput = z.input<typeof updateNozzleInput>;

/** SET-04: a pump has one or more nozzles. */
export const createPumpInput = z.strictObject({
  name: name(),
  nozzles: z.array(createNozzleInput).min(1, 'A pump needs at least one nozzle').max(20),
});
export type CreatePumpInput = z.input<typeof createPumpInput>;
export const updatePumpInput = z.strictObject({ name: name(), archived: z.boolean() }).partial();
export type UpdatePumpInput = z.input<typeof updatePumpInput>;

/** SET-06, SET-S4: a reason both ways, out of service and back. */
export const pumpServiceInput = z.strictObject({
  outOfService: z.boolean(),
  reason: z.string().trim().min(1, 'Give a reason').max(300),
});
export type PumpServiceInput = z.input<typeof pumpServiceInput>;

/** SET-05. */
export const meterResetInput = z.strictObject({
  oldFinal: meter,
  newStart: meter,
  reason: name(300),
  photoKey: z
    .string()
    .regex(/^meter-resets\/[0-9a-f-]{36}\.(png|jpg|webp)$/, 'Not a meter photo upload')
    .nullable()
    .default(null),
});
export type MeterResetInput = z.input<typeof meterResetInput>;
export const meterPhotoInput = z.strictObject({
  contentType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
});

/** SET-02. */
export const createFuelProductInput = z.strictObject({
  name: name(),
  unit: z.enum(['litre', 'kg', 'scm']),
});
export type CreateFuelProductInput = z.input<typeof createFuelProductInput>;
export const updateFuelProductInput = z
  .strictObject({ name: name(), archived: z.boolean() })
  .partial();
export type UpdateFuelProductInput = z.input<typeof updateFuelProductInput>;

const variantPart = optionalText(40).default(null);
const itemFields = {
  name: name(120),
  categoryId: z.uuid().nullable(),
  brand: optionalText(120),
  sku: optionalText(60),
  barcodes: z
    .array(
      z
        .string()
        .trim()
        .regex(/^[^\s;]{1,60}$/, 'Not a barcode'),
    )
    .max(50)
    .transform((codes) => [...new Set(codes)]),
  packs: z.array(z.strictObject({ name: name(40), factorMilli: positive })).max(20),
  variants: z
    .array(
      z
        .strictObject({ size: variantPart, grade: variantPart, colour: variantPart })
        .refine((v) => v.size ?? v.grade ?? v.colour, 'Enter a size, grade or colour'),
    )
    .max(200),
  vatStatus: z.enum(['standard', 'zero_rated', 'exempt']),
  trackExpiry: z.boolean(),
  /** POS-12: an attendant may sell it from the forecourt. */
  forecourt: z.boolean(),
  /** BR-MRT-03: a drum: the item in litres that one base unit of this turns into when it is opened. */
  opensInto: z.strictObject({ productId: z.uuid(), litresMilli: positive }).nullable(),
  reorderLevels: z.array(z.strictObject({ stationId: z.uuid(), levelMilli: digits })).max(500),
  /** Values by custom field id. */
  customFields: z.record(z.uuid(), z.string().trim().max(200)),
};

/** SET-07. */
export const createItemInput = z.strictObject({
  ...itemFields,
  /** The base unit stock is kept in. It can't change afterwards: every quantity is in it. */
  unit: name(40),
  categoryId: itemFields.categoryId.default(null),
  brand: itemFields.brand.default(null),
  sku: itemFields.sku.default(null),
  barcodes: itemFields.barcodes.default([]),
  packs: itemFields.packs.default([]),
  variants: itemFields.variants.default([]),
  vatStatus: itemFields.vatStatus.default('standard'),
  trackExpiry: itemFields.trackExpiry.default(false),
  forecourt: itemFields.forecourt.default(false),
  opensInto: itemFields.opensInto.default(null),
  reorderLevels: itemFields.reorderLevels.default([]),
  customFields: itemFields.customFields.default({}),
});
export type CreateItemInput = z.input<typeof createItemInput>;
/** Only what changes. Lists are given whole: what is missing from one is removed or archived. */
export const updateItemInput = z.strictObject({ ...itemFields, archived: z.boolean() }).partial();
export type UpdateItemInput = z.input<typeof updateItemInput>;

const pageNumber = z.coerce.number().int().min(0).max(1_000_000);
export const catalogueQuery = z.object({
  q: z.string().trim().max(120).default(''),
  categoryId: z.uuid().optional(),
  archived: z.enum(['true', 'false']).default('false'),
  offset: pageNumber.default(0),
  limit: pageNumber.min(1).max(200).default(50),
});

/** SET-07, SET-09: a category or a custom field. */
export const createNamedInput = z.strictObject({ name: name(60) });
export const updateNamedInput = z.strictObject({ name: name(60), archived: z.boolean() }).partial();
export const starterCategoriesInput = z.strictObject({ keys: z.array(z.string()).min(1).max(20) });

/** SET-10, SET-11, SET-13: one price for the company, or the same one for several stations. */
export const setPriceInput = z
  .strictObject({
    productId: z.uuid(),
    /** The pack it prices; null for the base unit. */
    unitId: z.uuid().nullable().default(null),
    /** null = the company price. */
    stationIds: z
      .array(z.uuid())
      .min(1, 'Choose at least one station')
      .max(500)
      .transform((ids) => [...new Set(ids)])
      .nullable(),
    priceKobo: positive,
    /** Left out = now. */
    effectiveAt: z.iso.datetime({ offset: true }).optional(),
    /** Station prices only: from then on the company price applies. */
    endsAt: z.iso.datetime({ offset: true }).nullable().default(null),
  })
  .refine((input) => input.endsAt === null || input.stationIds !== null, {
    path: ['endsAt'],
    message: 'Only a station price can have an end time',
  });
export type SetPriceInput = z.input<typeof setPriceInput>;

/**
 * SET-10 (CTO decisions, 19 Dec 2026): ends the station's own price now and cancels its scheduled ones.
 */
export const returnToCompanyPriceInput = z.strictObject({
  productId: z.uuid(),
  unitId: z.uuid().nullable().default(null),
  stationId: z.uuid(),
  /** The station's scheduled prices the person was shown and agreed to cancel: exactly those there are. */
  scheduledIds: z.array(z.uuid()).max(500).default([]),
});
export type ReturnToCompanyPriceInput = z.input<typeof returnToCompanyPriceInput>;

/** Every fuel product's prices, or one product's. */
export const pricesQuery = z.object({ productId: z.uuid().optional() });

/** SET-12. */
export const priceHistoryQuery = z.object({
  productId: z.uuid().optional(),
  stationId: z.uuid().optional(),
  kind: z.enum(['fuel', 'mart']).optional(),
  offset: pageNumber.default(0),
  limit: pageNumber.min(1).max(500).default(100),
  format: z.enum(['json', 'csv']).default('json'),
});
