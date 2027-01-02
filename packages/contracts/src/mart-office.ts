import { z } from 'zod';
import type { AfterExpensesItem, SessionExpenses } from './expenses.js';
import { terminalLabel, terminalReason, type CardCheckItem } from './shifts.js';

// POS-02, POS-06, POS-11: what the back office sends for the mart: a station's quick keys, the till's
// limits, and a decision on a till's cash difference. Amounts are strings of kobo.

const id = z.guid('An id is missing');
const kobo = z.string().regex(/^\d{1,15}$/, 'Use an amount of zero or more');

/** POS-02: up to 48 quick keys a station, 12 a page. */
export const QUICK_KEY_PAGES = 4;
export const QUICK_KEYS_PER_PAGE = 12;

export const quickKey = z.object({
  page: z.number().int().min(1).max(QUICK_KEY_PAGES),
  position: z.number().int().min(1).max(QUICK_KEYS_PER_PAGE),
  productId: id,
  /** A pack of the item, or null for its base unit. */
  unitId: id.nullable(),
});
export type QuickKeyInput = z.infer<typeof quickKey>;

/** POS-02: a station's whole set of quick keys; it replaces the set before it. */
export const quickKeysInput = z
  .object({
    stationId: id,
    keys: z.array(quickKey).max(QUICK_KEY_PAGES * QUICK_KEYS_PER_PAGE),
  })
  .refine(
    ({ keys }) => new Set(keys.map((key) => `${key.page}:${key.position}`)).size === keys.length,
    { path: ['keys'], message: 'Two keys are in the same place' },
  );
export type QuickKeysInput = z.infer<typeof quickKeysInput>;

export const stationQuery = z.object({ stationId: id });

/** POS-01, POS-06, POS-09, POS-11, BR-MRT-04: the till's own settings. */
export const tillSettingsInput = z
  .object({
    tillOpeningFloatKobo: kobo,
    /** POS-06: the largest line discount a cashier gives alone, in basis points (100 is 1%). */
    cashierDiscountLimitBp: z.number().int().min(0).max(10_000),
    /** POS-09: the largest refund a cashier gives alone. */
    cashierReturnLimitKobo: kobo,
    tillVarianceTier1Kobo: kobo,
    tillVarianceTier2Kobo: kobo,
  })
  .refine(
    ({ tillVarianceTier1Kobo: first, tillVarianceTier2Kobo: second }) =>
      BigInt(first) <= BigInt(second),
    {
      path: ['tillVarianceTier2Kobo'],
      message: 'The owner limit can’t be below the manager limit',
    },
  );
export type TillSettings = z.infer<typeof tillSettingsInput>;

/** POS-11: the tills of a station's trading day. */
export const tillDayQuery = z.object({
  stationId: id,
  tradingDay: z.iso.date('Use a date'),
});

/** POS-11, BR-MRT-04: accept a till's last count, or send it back to be counted again. */
export const tillDecisionInput = z.object({
  closingId: id,
  decision: z.enum(['accept', 'recount']),
  comment: z.string().trim().min(1, 'Say why').max(300),
});
export type TillDecisionInput = z.infer<typeof tillDecisionInput>;

/** PRD-GAPS No. 112 (ADR 0038): a card terminal's total of a closed shop till, from the back office. */
export const tillTerminalInput = z.object({
  label: terminalLabel,
  totalKobo: kobo.transform((text) => BigInt(text)),
  /** Only when it replaces an earlier total. */
  reason: terminalReason,
});
export type TillTerminalInput = z.output<typeof tillTerminalInput>;
export type TillTerminalBody = z.input<typeof tillTerminalInput>;

/** One till of the day, as the back office lists it. */
export interface TillSummary {
  id: string;
  stationId: string;
  cashierId: string;
  cashierName: string | null;
  status: 'open' | 'pending_approval' | 'closed';
  openedAt: string;
  tradingDay: string;
  openingFloatKobo: string;
  sales: number;
  /** What the till sold, less voided sales. */
  salesKobo: string;
  /** The last count, or null before the till is counted. */
  count: TillCount | null;
  /** POS-12: the shift of a forecourt till, which is counted with the shift; null for a mart till. */
  shiftId: string | null;
  /** EXP1-03, EXP1-04: the expenses paid from the till's cash. Missing from an older server. */
  expenses?: SessionExpenses;
}

export interface TillCount {
  id: string;
  attempt: number;
  cashSalesKobo: string;
  cashRefundsKobo: string;
  openingFloatKobo: string;
  cardKobo: string;
  transferKobo: string;
  expectedCashKobo: string;
  declaredCashKobo: string;
  varianceKobo: string;
  /** automatic, manager or owner. */
  band: string;
  /** EXP1-03: the approved till-cash expenses this count took off. Missing from an older server. */
  pettyCashKobo?: string;
  /** EXP1-03: the figures after an expense approved or reversed since; null when none was. */
  afterExpenses?: AfterExpensesItem | null;
  closedAt: string;
  countedBy: string | null;
  decision: {
    decision: 'accept' | 'recount';
    comment: string;
    by: string | null;
    at: string;
  } | null;
}

/** One sale of a till, for its panel. */
export interface TillSaleRow {
  id: string;
  receiptNo: string;
  soldAt: string;
  totalKobo: string;
  discountKobo: string;
  vatKobo: string;
  methods: string[];
  voided: boolean;
}

export interface TillDetail extends TillSummary {
  stationName: string;
  counts: TillCount[];
  saleRows: TillSaleRow[];
  returnsKobo: string;
  /**
   * BR-SHF-09: a closed shop till's card terminals. On basis 'shift' the totals are its own; 'day' means a terminal it
   * shared is checked for the whole day; null, not entered. Null for an open till and a forecourt till. Missing from
   * an older server.
   */
  card?: (CardCheckItem & { mayEnter: boolean; mayReplace: boolean }) | null;
}

/** POS-02: a station's quick keys, and the mart items that may go on one. */
export interface QuickKeySet {
  stationId: string;
  keys: (QuickKeyInput & { name: string; unitName: string })[];
  items: { id: string; name: string; unit: string; packs: { id: string; name: string }[] }[];
  /** Whether this person may change them (station managers may only look). */
  mayEdit: boolean;
}

// ---------------------------------------------------------------------------------------------------
// Promotions (POS-06)

const milli = z.string().regex(/^[1-9]\d{0,14}$/, 'Use a quantity above zero');

/**
 * POS-06: a promotion at one station, from its start to its end. buy_x_get_y: buying `buyQuantityMilli`
 * of the item (thousandths of its base unit) gives `freeQuantityMilli` of the free item. fuel_free_item:
 * a fuel sale above `minFuelKobo` gives it.
 */
export const promotionInput = z
  .object({
    stationId: id,
    kind: z.enum(['buy_x_get_y', 'fuel_free_item']),
    name: z.string().trim().min(1, 'Give it a name').max(60),
    productId: id.nullable(),
    buyQuantityMilli: milli.nullable(),
    freeProductId: id,
    freeQuantityMilli: milli,
    minFuelKobo: kobo.nullable(),
    startsAt: z.iso.datetime({ offset: true, message: 'Use a date and time' }),
    endsAt: z.iso.datetime({ offset: true, message: 'Use a date and time' }),
  })
  .refine(({ kind, productId }) => kind !== 'buy_x_get_y' || productId !== null, {
    path: ['productId'],
    message: 'Choose the item to buy',
  })
  .refine(({ kind, buyQuantityMilli }) => kind !== 'buy_x_get_y' || buyQuantityMilli !== null, {
    path: ['buyQuantityMilli'],
    message: 'Say how many to buy',
  })
  .refine(({ kind, minFuelKobo }) => kind !== 'fuel_free_item' || minFuelKobo !== null, {
    path: ['minFuelKobo'],
    message: 'Say how much fuel earns it',
  })
  .refine(({ startsAt, endsAt }) => Date.parse(endsAt) > Date.parse(startsAt), {
    path: ['endsAt'],
    message: 'It must end after it starts',
  });
export type PromotionInput = z.infer<typeof promotionInput>;

/** POS-06: a promotion as the back office lists it. */
export interface PromotionRow {
  id: string;
  stationId: string;
  kind: 'buy_x_get_y' | 'fuel_free_item';
  name: string;
  productId: string | null;
  productName: string | null;
  buyQuantityMilli: string | null;
  freeProductId: string;
  freeProductName: string;
  /** The bought item's base unit, which `buyQuantityMilli` is in. */
  productBaseUnit: string | null;
  /** The free item's base unit, which `freeQuantityMilli` is in. */
  freeBaseUnit: string;
  freeQuantityMilli: string;
  minFuelKobo: string | null;
  startsAt: string;
  endsAt: string;
  cancelledAt: string | null;
  /** Free items given so far. */
  givenCount: number;
}

/** POS-09: an older receipt, looked up on the server when the phone no longer holds it. */
export const receiptQuery = z.object({
  stationId: id,
  receiptNo: z.string().trim().min(1, 'Type the receipt number').max(40),
});

const thousandths = z.string().regex(/^\d{1,18}$/);
/** POS-09: what a return needs of that receipt. Amounts and quantities are strings of kobo and thousandths. */
export const receiptForReturn = z.object({
  saleId: id,
  receiptNo: z.string(),
  totalKobo: kobo,
  soldAt: z.string(),
  voided: z.boolean(),
  lines: z.array(
    z.object({
      id,
      productId: id,
      name: z.string(),
      unitName: z.string(),
      /** Thousandths of the base unit in one of `unitName`. */
      factorMilli: thousandths,
      quantityMilli: thousandths,
      netKobo: kobo,
      vatKobo: kobo,
      returnedMilli: thousandths,
      /** POS-06: the promotion that made it free, and whether it came with a fuel sale. */
      promotionId: id.nullable(),
      withFuel: z.boolean(),
    }),
  ),
  methods: z.array(z.string()),
});
export type ReceiptForReturnAnswer = z.infer<typeof receiptForReturn>;
