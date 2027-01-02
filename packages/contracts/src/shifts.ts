import { z } from 'zod';
import { afterExpensesItem, sessionExpenses } from './expenses.js';

// SHF-01 to SHF-12: what a device uploads for a shift, a fuel sale, a void, a meter reading at a price
// change, a pump test, a closing, a recount and a decision on a variance. Field names are the synced
// columns'. Amounts and quantities are strings of digits: kobo, and thousandths of the product's unit. When
// each was made is the upload entry's createdAt, and who by its createdBy.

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
 * BR-SHF-03, SHF-06, NFR-22 (ADR 0007, item 3): every fixed reason list ends with "other", and "other"
 * needs a typed reason. ADR 0008 item 2 settles the lists; the wording is confirmed with the pilot stations.
 */
export const OTHER_NEEDS_NOTE = 'Type the reason when you choose Other';
const otherHasNote = (entry: { reason?: string | null; note: string | null }) =>
  entry.reason !== 'other' || entry.note !== null;

/** BR-SHF-03: why an opening meter differs from the last closing one. */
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
export const shiftOpeningNozzle = z
  .object({
    nozzle_id: id,
    /** The last reading the device knew, shown before the person typed theirs. */
    previous_meter: meter,
    opening_meter: meter,
    reason: z.enum(METER_MISMATCH_REASONS).nullish(),
    note,
  })
  .refine(otherHasNote, { path: ['note'], error: OTHER_NEEDS_NOTE });
export type ShiftOpeningNozzle = z.input<typeof shiftOpeningNozzle>;

/** A column that holds JSON text: the lists of a record arrive with it, as one change. */
const json = z
  .string()
  .max(20_000)
  .transform((text, context) => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      context.addIssue({ code: 'custom', message: 'A list in this record cannot be read' });
      return z.NEVER;
    }
  });
const eachOnce = (nozzles: readonly { nozzle_id: string }[]) =>
  new Set(nozzles.map((nozzle) => nozzle.nozzle_id)).size === nozzles.length;

const openingNozzles = json.pipe(
  z
    .array(shiftOpeningNozzle)
    .min(1, 'Choose at least one nozzle')
    .max(50)
    .refine(eachOnce, 'A nozzle is listed twice'),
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
export const fuelSaleVoidUpload = z
  .object({
    sale_id: id,
    reason: z.enum(VOID_REASONS),
    note,
    /** The manager whose PIN was entered on the device. */
    approved_by: id.nullish(),
  })
  .refine(otherHasNote, { path: ['note'], error: OTHER_NEEDS_NOTE });

/** BR-SHF-05: a row of `shift_price_readings` from a device. Read when the upload entry was made. */
export const priceReadingUpload = z.object({
  shift_id: id,
  nozzle_id: id,
  /** When the price changed. */
  effective_at: z.iso.datetime().transform((text) => new Date(text)),
  meter,
});

/** SHF-08: a row of `pump_tests` from a device: a test, or an entry that takes one back. */
export const pumpTestUpload = z.union([
  z.object({
    reverses_id: id,
    reason: z.string().trim().min(1, 'Say why').max(300),
  }),
  z
    .object({
      reverses_id: z.null().optional(),
      shift_id: id,
      nozzle_id: id,
      dispensed_milli: positive,
      returned_milli: amount,
      // SHF-08 (ADR 0007 item 7): the witness is a member of staff of the station, not the recorder, named
      // by staff number; the server finds their name. A regulator cannot witness: their visit is a
      // station inspection event (ADR 0008 item 4, P1.4).
      witness_staff_number: z.string().trim().min(1, 'Say who saw the test').max(20),
    })
    .refine((test) => test.returned_milli <= test.dispensed_milli, {
      error: 'More went back to the tank than was dispensed',
    }),
]);

/** SHF-10: cash counted note by note. `notes` is the number of each note by its value in naira. */
export const cashCount = z.object({
  notes: z.partialRecord(
    z.enum(['1000', '500', '200', '100', '50', '20', '10', '5']),
    z.number().int().min(0).max(1_000_000),
  ),
  coins_kobo: amount,
});
export type CashCount = z.input<typeof cashCount>;

/** SHF-07, SHF-10: the money side of a closing or a recount. */
const declaration = {
  declared_cash_kobo: amount,
  /** Null when the person typed a total. */
  cash_count: json.pipe(cashCount).nullish(),
  /** In totals mode only (BR-SHF-11). */
  card_kobo: amount.nullish(),
  transfer_kobo: amount.nullish(),
  /** What the screen showed as expected, so a difference from the server's figure can be seen. */
  expected_cash_kobo: z
    .string()
    .regex(/^-?\d{1,15}$/, 'Use a whole number')
    .transform((text) => BigInt(text)),
};

/** SHF-09: one nozzle's closing meter. */
export const shiftClosingNozzle = z.object({ nozzle_id: id, closing_meter: meter });
export type ShiftClosingNozzle = z.input<typeof shiftClosingNozzle>;

/** SHF-09: a row of `shift_closings` from a device. Its first declaration gets the same id. */
export const shiftClosingUpload = z.object({
  shift_id: id,
  nozzles: json.pipe(
    z.array(shiftClosingNozzle).min(1).max(50).refine(eachOnce, 'A nozzle is listed twice'),
  ),
  ...declaration,
});

/** SHF-12: a row of `shift_declarations` from a device: the recount after a rejection. */
export const shiftRecountUpload = z.object({ shift_id: id, ...declaration });

export const VARIANCE_DECISIONS = ['approve', 'reject'] as const;

/** SHF-12: what an approver says, from the app or the back office. */
export const varianceDecisionInput = z.object({
  decision: z.enum(VARIANCE_DECISIONS),
  comment: z.string().trim().min(1, 'Say why').max(300),
});
export type VarianceDecisionInput = z.infer<typeof varianceDecisionInput>;

/** SHF-12: a row of `shift_decisions` from a device. */
export const shiftDecisionUpload = varianceDecisionInput.extend({ declaration_id: id });

/** SHF-17: an owner opens a closed shift again. */
export const shiftReopenInput = z.object({
  reason: z.string().trim().min(1, 'Say why').max(300),
});
export type ShiftReopenInput = z.input<typeof shiftReopenInput>;

/** SHF-17, BR-SHF-12: the whole closing as it should have been. It becomes the shift's next version. */
export const shiftCorrectionInput = z.object({
  nozzles: z
    .array(z.object({ nozzleId: id, openingMeter: meter, closingMeter: meter }))
    .min(1)
    .max(50)
    .refine(
      (list) => new Set(list.map(({ nozzleId }) => nozzleId)).size === list.length,
      'Give each nozzle once',
    ),
  cardKobo: amount,
  transferKobo: amount,
  declaredCashKobo: amount,
});
export type ShiftCorrectionInput = z.input<typeof shiftCorrectionInput>;

/** SHF-13: a card terminal's name, as its slips or the staff call it. */
export const terminalLabel = z.string().trim().min(1, 'Name the terminal').max(40);

const terminal = {
  /** Null for a terminal that served the whole station that day. */
  shift_id: id.nullable(),
  trading_day: z.iso.date('Choose a day'),
  label: terminalLabel,
  total_kobo: amount,
};

/** PRD-GAPS No. 10 (ADR 0038): why a total replaces an earlier one; only then is it needed. */
export const terminalReason = z
  .string()
  .trim()
  .max(300)
  .nullish()
  .transform((text) => text || null);

/** SHF-13: a row of `terminal_totals` from a device. */
export const terminalTotalUpload = z.object({
  ...terminal,
  // PowerSync leaves empty columns out of an upload.
  shift_id: id.nullish().transform((shift) => shift ?? null),
  reason: terminalReason,
});

/** SHF-13: the same from the back office. */
export const terminalTotalInput = z.object({
  stationId: id,
  shiftId: terminal.shift_id,
  tradingDay: terminal.trading_day,
  label: terminal.label,
  totalKobo: terminal.total_kobo,
  reason: terminalReason,
});
export type TerminalTotalInput = z.input<typeof terminalTotalInput>;

/** SHF-15: which day's reports to show. */
export const shiftReportQuery = z.object({ stationId: id, tradingDay: terminal.trading_day });

/** SHF-11: a shift waiting for someone to accept its variance, or for a recount. Amounts are kobo. */
export interface ShiftApproval {
  shiftId: string;
  stationId: string;
  stationName: string;
  attendantName: string | null;
  /** The trading day it belongs to: a shift of an earlier day can still wait (README section 7). */
  tradingDay: string;
  /** The pumps of the nozzles it held, by name. */
  pumps: string[];
  openedAt: string;
  closedAt: string;
  mode: (typeof RECORDING_MODES)[number];
  /** BR-SHF-08: who must accept the latest count, by the limits in force when it was counted. */
  band: 'manager' | 'owner';
  /** BR-SHF-05: the meter at a price change was entered late, so the split between prices is an estimate. */
  latePriceReading: boolean;
  /** SHF-08: pumped for tests and poured back, left out of the sales. Thousandths of a litre. */
  testedMilli: string;
  /** The caller may decide the latest declaration now; otherwise `waitingFor` says who or what is next. */
  canDecide: boolean;
  waitingFor: 'decision' | 'owner' | 'someone_else' | 'recount';
  /** Oldest first: the original stays when the cash is counted again. */
  declarations: ShiftDeclarationItem[];
}

/** Kobo or thousandths as a string of digits, as the API sends them. */
const digits = z.string().regex(/^-?\d{1,18}$/, 'Not a whole number');

export const shiftDeclarationItem = z.object({
  id: z.string(),
  expectedSalesKobo: digits,
  cardKobo: digits,
  transferKobo: digits,
  expectedCashKobo: digits,
  declaredCashKobo: digits,
  varianceKobo: digits,
  /** EXP1-03: the approved expenses paid from the shift's cash that this count took off. Missing from an older server. */
  pettyCashKobo: digits.optional(),
  /** EXP1-03: the figures after an expense approved or reversed since; null when none was. */
  afterExpenses: afterExpensesItem.nullable().optional(),
  declaredAt: z.string(),
  declaredByName: z.string().nullable(),
  decision: z
    .object({
      decision: z.enum(VARIANCE_DECISIONS),
      comment: z.string(),
      decidedAt: z.string(),
      decidedByName: z.string().nullable(),
    })
    .nullable(),
});
export type ShiftDeclarationItem = z.infer<typeof shiftDeclarationItem>;

/** PRD-GAPS No. 10 (ADR 0038): a terminal's total that replaced an earlier one. Kobo. */
export const terminalChangeItem = z.object({
  beforeKobo: digits,
  totalKobo: digits,
  at: z.string(),
  byName: z.string().nullable(),
  /** Null when it came from a phone that did not know of the total before, or that is too old to ask. */
  reason: z.string().nullable(),
  /** Made before the trading day ended, and received after. */
  late: z.boolean(),
});
export type TerminalChangeItem = z.infer<typeof terminalChangeItem>;

/** BR-SHF-09: kobo. No difference until a terminal's total is entered. */
export const cardCheckItem = z.object({
  terminals: z.array(
    z.object({
      /** NFR-22: the standing total, whose slip photo GET /documents finds. Missing from an older server. */
      id: z.string().optional(),
      label: z.string(),
      totalKobo: digits,
      /** PRD-GAPS No. 10: each change of this total, oldest first. Missing from an older server. */
      changes: z.array(terminalChangeItem).optional(),
    }),
  ),
  cardSalesKobo: digits,
  differenceKobo: digits.nullable(),
  alert: z.boolean(),
  /**
   * BR-SHF-09 (ADR 0007 item 9): the totals used, the shift's own or the day's; null while none is entered.
   * On a shift with no difference, 'day' means the day's totals check its card sales.
   */
  basis: z.enum(['shift', 'day']).nullable(),
});
export type CardCheckItem = z.infer<typeof cardCheckItem>;

/** Quantities are thousandths of the unit, meters as read: "1040.50". */
export const shiftReportNozzle = z.object({
  nozzleId: z.string(),
  label: z.string(),
  productName: z.string(),
  unit: z.string(),
  openingMeter: z.string(),
  closingMeter: z.string(),
  testedMilli: digits,
  soldMilli: digits,
  valueKobo: digits,
  /** One per price; `estimated` when the meter at the change was entered late (BR-SHF-05). */
  prices: z.array(
    z.object({
      priceKobo: digits,
      soldMilli: digits,
      valueKobo: digits,
      estimated: z.boolean(),
    }),
  ),
});
export type ShiftReportNozzle = z.infer<typeof shiftReportNozzle>;

/** SHF-15, SHF-17: one version of a shift's closing. */
export const shiftVersion = z.object({
  /** 1 is the closing made on the device; each correction adds one. */
  version: z.number().int(),
  latePriceReading: z.boolean(),
  nozzles: z.array(shiftReportNozzle),
  /** Oldest first; the last one counts. */
  declarations: z.array(shiftDeclarationItem),
  /** Why this version was opened again, or null while it stands. */
  reopened: z
    .object({ reason: z.string(), at: z.string(), byName: z.string().nullable() })
    .nullable(),
});
export type ShiftVersion = z.infer<typeof shiftVersion>;

/**
 * SHF-03 (ADR 0007 item 4): a sale kept as charged on the device, valued at the price in force at its
 * time. Kobo and thousandths. Expected sales value still comes from the meters (BR-SHF-05).
 */
export const priceCorrectedSale = z.object({
  saleId: z.string(),
  label: z.string(),
  soldAt: z.string(),
  quantityMilli: digits,
  /** What the device charged per unit, and in all. */
  chargedPriceKobo: digits,
  chargedKobo: digits,
  /** The price in force at the sale's time, and the sale's value at it. */
  priceInForceKobo: digits,
  valueKobo: digits,
});
export type PriceCorrectedSale = z.infer<typeof priceCorrectedSale>;

/** SHF-15: what one shift sold and how it was paid, by its latest version. */
export const shiftReport = shiftVersion.extend({
  shiftId: z.string(),
  attendantName: z.string().nullable(),
  /** SHF-15: the worker's role at the station when the shift opened, such as `station_manager`. */
  attendantRole: z.string().nullable(),
  mode: z.enum(RECORDING_MODES),
  /** 'reopened' until its correction is entered; the figures are then still the wrong ones. */
  status: z.enum(['pending_approval', 'closed', 'reopened']),
  openedAt: z.string(),
  closedAt: z.string(),
  card: cardCheckItem,
  /** SHF-03 (ADR 0007 item 4): sales the device made at another price than the one in force then. */
  priceCorrected: z.array(priceCorrectedSale),
  /**
   * POS-12: what its forecourt shop sales took, by method, voided sales left out; kobo. Its card sales are in
   * `card.cardSalesKobo`. Missing from an older server.
   */
  shop: z.object({ cashKobo: digits, cardKobo: digits, transferKobo: digits }).optional(),
  /** EXP1-03, EXP1-04: the expenses paid from the shift's cash. Missing from an older server. */
  expenses: sessionExpenses.optional(),
  /** SHF-17: the versions this one replaced, oldest first. */
  earlier: z.array(shiftVersion),
});
export type ShiftReport = z.infer<typeof shiftReport>;

/** SHF-13, SHF-15: a station's trading day, as GET /shifts/reports answers (ADR 0011). */
export const shiftDay = z.object({
  /** Shifts of the day that have not closed, so are in no figure here. */
  openShifts: z.number().int(),
  /** The terminals that served the whole station. */
  card: cardCheckItem,
  /**
   * PRD-GAPS No. 112 (ADR 0038): `card` also covers a shop till that shared a terminal with the forecourt. Missing from
   * an older server.
   */
  withShop: z.boolean().optional(),
  /** The caller may enter terminal totals. */
  mayEnter: z.boolean(),
  /**
   * PRD-GAPS No. 10 (ADR 0038): the caller may replace a total: until the trading day ends whoever may enter one, then
   * an owner only. Missing from an older server.
   */
  mayReplace: z.boolean().optional(),
  /** SHF-17: the caller may open a closed shift again and correct it. */
  mayReopen: z.boolean(),
  /**
   * BR-SHF-12 (ADR 0007 item 10): the caller may enter the correction of a reopened shift: the owner, or a
   * manager of the station with the shift-close permission.
   */
  mayCorrect: z.boolean(),
  shifts: z.array(shiftReport),
});
export type ShiftDay = z.infer<typeof shiftDay>;
