// The mart till's rules (POS-01 to POS-14, BR-MRT-02 to 04, BR-MRT-06). Integers only: money in kobo,
// quantities in thousandths, rates in basis points (750 is 7.5%).
import { lineAmountKobo } from './money.js';
import type { VatStatus } from './setup-rules.js';
import {
  cashVarianceKobo,
  varianceBand,
  type VarianceBand,
  type VarianceThresholds,
} from './shifts.js';

/** A hundred percent in basis points. */
const WHOLE_BP = 10_000n;
const THOUSANDTHS = 1000n;

/** `numerator / denominator` for non-negative numbers, a half rounded up. */
function halfUp(numerator: bigint, denominator: bigint): bigint {
  return (2n * numerator + denominator) / (2n * denominator);
}

const sum = (values: readonly bigint[]) => values.reduce((total, value) => total + value, 0n);

// ---------------------------------------------------------------------------------------------------
// VAT (BR-MRT-06, POS-13)

/** BR-MRT-06, assumption A5: 7.5% unless the platform has set another rate. */
export const DEFAULT_VAT_RATE_BP = 750;

/** One VAT rate as the platform set it. */
export interface VatRate {
  rateBp: number;
  effectiveAt: Date;
}

/** BR-MRT-06: the rate in force at an instant: the latest already effective, or 7.5% before any. */
export function vatRateAt(rates: readonly VatRate[], at: Date): number {
  let found: VatRate | null = null;
  for (const rate of rates) {
    if (rate.effectiveAt.getTime() > at.getTime()) continue;
    if (!found || rate.effectiveAt.getTime() > found.effectiveAt.getTime()) found = rate;
  }
  return found ? found.rateBp : DEFAULT_VAT_RATE_BP;
}

/** The rate a line carries: none for zero-rated and exempt items. */
export function lineVatRateBp(status: VatStatus, rateBp: number): number {
  return status === 'standard' ? rateBp : 0;
}

/**
 * BR-MRT-06: the VAT inside a VAT-inclusive amount: amount × rate ÷ (100% + rate), rounded half-up.
 * Worked once per line, after its discount.
 */
export function vatInclusiveKobo(amountKobo: bigint, rateBp: number): bigint {
  if (rateBp <= 0 || amountKobo === 0n) return 0n;
  const rate = BigInt(rateBp);
  const size = amountKobo < 0n ? -amountKobo : amountKobo;
  const vat = halfUp(size * rate, WHOLE_BP + rate);
  return amountKobo < 0n ? -vat : vat;
}

// ---------------------------------------------------------------------------------------------------
// Units and quantities (BR-MRT-02, BR-MRT-03, POS-03)

/** BR-MRT-02: thousandths of the base unit in the base unit itself. */
export const BASE_FACTOR_MILLI = 1000n;

/** BR-MRT-02: a quantity in a pack, in the item's base unit (thousandths), rounded half-up. */
export function baseQuantityMilli(quantityMilli: bigint, factorMilli: bigint): bigint {
  if (factorMilli <= 0n) throw new RangeError('A unit factor must be above zero');
  const size = quantityMilli < 0n ? -quantityMilli : quantityMilli;
  const base = halfUp(size * factorMilli, THOUSANDTHS);
  return quantityMilli < 0n ? -base : base;
}

/**
 * BR-MWH-02: the price of one pack: its own price when it has one, otherwise the base price × the
 * factor (half-up). Null when neither is set.
 */
export function packPriceKobo(
  packPrice: bigint | null,
  basePrice: bigint | null,
  factorMilli: bigint,
): bigint | null {
  if (packPrice !== null) return packPrice;
  return basePrice === null ? null : lineAmountKobo(factorMilli, basePrice);
}

/**
 * Base units sold loose by measure (POS-03, BR-MRT-03): open-drum lubricant in litres, to 0.1.
 * TODO(PRD-GAP): the PRD names no flag for an open drum; an item whose base unit is a litre or a kg is
 * sold to 0.1 of it, every other unit in whole ones.
 */
export const LOOSE_UNITS = ['litre', 'kg'] as const;

/** The smallest step a till line moves by, in thousandths of the unit sold. */
export function quantityStepMilli(baseUnit: string, factorMilli: bigint): bigint {
  const loose = (LOOSE_UNITS as readonly string[]).includes(baseUnit.toLowerCase());
  return loose && factorMilli === BASE_FACTOR_MILLI ? 100n : THOUSANDTHS;
}

/** POS-03: a quantity the till may sell: above zero and a whole number of steps. */
export function isSellableQuantity(quantityMilli: bigint, stepMilli: bigint): boolean {
  return quantityMilli > 0n && quantityMilli % stepMilli === 0n;
}

// ---------------------------------------------------------------------------------------------------
// Sale lines, discounts and totals (POS-03, POS-05, POS-06, POS-13)

export const PRICE_SOURCES = ['retail', 'customer_group', 'customer', 'quote', 'manual'] as const;
export type PriceSource = (typeof PRICE_SOURCES)[number];

/** A line as the cashier rang it up. */
export interface TillLineInput {
  quantityMilli: bigint;
  unitPriceKobo: bigint;
  /** In kobo, at most the line's gross. */
  lineDiscountKobo: bigint;
  vatStatus: VatStatus;
  /** POS-06: a promotion's free item, its whole amount taken off; never the cashier's discount. */
  free?: boolean;
}

/** A line as it is charged. */
export interface TillLine {
  grossKobo: bigint;
  lineDiscountKobo: bigint;
  saleDiscountKobo: bigint;
  netKobo: bigint;
  vatRateBp: number;
  vatKobo: bigint;
}

export interface TillTotals {
  lines: TillLine[];
  grossKobo: bigint;
  discountKobo: bigint;
  totalKobo: bigint;
  vatKobo: bigint;
}

/**
 * POS-06: shares a sale discount over the lines in proportion to what each still costs, largest
 * remainder first, so the shares add up to the discount exactly. Earlier lines win a tie.
 */
export function shareDiscount(amountsKobo: readonly bigint[], discountKobo: bigint): bigint[] {
  const total = sum(amountsKobo);
  if (discountKobo <= 0n || total <= 0n) return amountsKobo.map(() => 0n);
  if (discountKobo > total) throw new RangeError('A discount cannot exceed what is discounted');
  const shares = amountsKobo.map((amount) => (amount * discountKobo) / total);
  let left = discountKobo - sum(shares);
  const order = amountsKobo
    .map((amount, index) => ({ index, remainder: (amount * discountKobo) % total }))
    .sort((a, b) =>
      a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
    );
  for (const { index } of order) {
    if (left === 0n) break;
    shares[index]! += 1n;
    left -= 1n;
  }
  return shares;
}

/**
 * POS-03, POS-06, POS-13, BR-MRT-06: every line's amount (quantity × price, rounded once), its own
 * discount, its share of the sale discount, and the VAT inside what is left; and the sale's totals.
 */
export function tillTotals(
  inputs: readonly TillLineInput[],
  saleDiscountKobo: bigint,
  vatRateBp: number,
): TillTotals {
  const gross = inputs.map((line) => lineAmountKobo(line.quantityMilli, line.unitPriceKobo));
  inputs.forEach((line, index) => {
    if (line.lineDiscountKobo < 0n || line.lineDiscountKobo > gross[index]!)
      throw new RangeError('A line discount must be between nothing and the line amount');
  });
  const afterLine = gross.map((amount, index) => amount - inputs[index]!.lineDiscountKobo);
  const shares = shareDiscount(afterLine, saleDiscountKobo);
  const lines = inputs.map((line, index): TillLine => {
    const netKobo = afterLine[index]! - shares[index]!;
    const rate = lineVatRateBp(line.vatStatus, vatRateBp);
    return {
      grossKobo: gross[index]!,
      lineDiscountKobo: line.lineDiscountKobo,
      saleDiscountKobo: shares[index]!,
      netKobo,
      vatRateBp: rate,
      vatKobo: vatInclusiveKobo(netKobo, rate),
    };
  });
  const grossKobo = sum(lines.map((line) => line.grossKobo));
  const totalKobo = sum(lines.map((line) => line.netKobo));
  return {
    lines,
    grossKobo,
    discountKobo: grossKobo - totalKobo,
    totalKobo,
    vatKobo: sum(lines.map((line) => line.vatKobo)),
  };
}

/**
 * POS-06: a discount needs a manager's PIN when it is more than the cashier's limit, a share of the
 * amount it is taken from (basis points; the default 0 means any discount does).
 */
export function discountNeedsManager(
  discountKobo: bigint,
  amountKobo: bigint,
  limitBp: number,
): boolean {
  if (discountKobo <= 0n) return false;
  return discountKobo * WHOLE_BP > amountKobo * BigInt(limitBp);
}

/**
 * POS-06: whether a sale's discounts need a manager's PIN: a line's own discount against that line's
 * amount, and the sale discount against what is left after the line discounts, each by the cashier's
 * limit. Promotions are not discounts the cashier gives, so they never count here.
 */
export function saleDiscountNeedsManager(
  inputs: readonly TillLineInput[],
  saleDiscountKobo: bigint,
  limitBp: number,
): boolean {
  const gross = inputs.map((line) => lineAmountKobo(line.quantityMilli, line.unitPriceKobo));
  const lineOver = inputs.some(
    (line, index) =>
      !line.free && discountNeedsManager(line.lineDiscountKobo, gross[index]!, limitBp),
  );
  const afterLines = sum(gross) - sum(inputs.map((line) => line.lineDiscountKobo));
  return lineOver || discountNeedsManager(saleDiscountKobo, afterLines, limitBp);
}

/** POS-06: a percentage discount of an amount, in kobo, rounded half-up. */
export function percentDiscountKobo(amountKobo: bigint, percentBp: number): bigint {
  return halfUp(amountKobo * BigInt(percentBp), WHOLE_BP);
}

// ---------------------------------------------------------------------------------------------------
// Payments (POS-05)

export const TILL_PAYMENT_METHODS = ['cash', 'card', 'transfer'] as const;
export type TillPaymentMethod = (typeof TILL_PAYMENT_METHODS)[number];

export interface TillPayment {
  method: TillPaymentMethod;
  amountKobo: bigint;
  /** Cash only: what the customer handed over. */
  tenderedKobo?: bigint | null;
}

/** POS-05: what is still to pay (positive) or paid too much (negative). */
export function amountDueKobo(totalKobo: bigint, payments: readonly TillPayment[]): bigint {
  return totalKobo - sum(payments.map((payment) => payment.amountKobo));
}

/** POS-05: the sale completes only when the payments add up to its total exactly. */
export function paymentsSettle(totalKobo: bigint, payments: readonly TillPayment[]): boolean {
  // POS-06: a sale of free items alone costs ₦0 and needs no payment; any other total needs them.
  if (payments.length === 0) return totalKobo === 0n;
  return (
    payments.every((payment) => payment.amountKobo > 0n) &&
    amountDueKobo(totalKobo, payments) === 0n
  );
}

/** POS-05: the change for a cash payment; null when less was handed over than it pays. */
export function changeKobo(payment: TillPayment): bigint | null {
  const tendered = payment.tenderedKobo ?? payment.amountKobo;
  return tendered < payment.amountKobo ? null : tendered - payment.amountKobo;
}

// ---------------------------------------------------------------------------------------------------
// Receipt numbers (POS-08)

/** POS-08: station code, device code and sequence: "SA1B2C3D-7-42". */
export function receiptNumber(stationCode: string, deviceCode: number, seq: number): string {
  if (!Number.isSafeInteger(deviceCode) || deviceCode < 1) throw new RangeError('Bad device code');
  if (!Number.isSafeInteger(seq) || seq < 1) throw new RangeError('Bad receipt sequence');
  return `${stationCode}-${deviceCode}-${seq}`;
}

/**
 * POS-08: the next sequence on a device: one past the highest it has used, by its own count or the
 * server's (after a reinstall the server's is the one that remembers).
 */
export function nextReceiptSeq(localLast: number | null, serverLast: number | null): number {
  return Math.max(localLast ?? 0, serverLast ?? 0) + 1;
}

// ---------------------------------------------------------------------------------------------------
// Parked sales (POS-10)

/** POS-10: a cashier may park this many sales. */
export const MAX_PARKED_SALES = 5;

// ---------------------------------------------------------------------------------------------------
// Returns (POS-09)

export const RETURN_REASONS = ['faulty', 'wrong_item', 'changed_mind', 'expired', 'other'] as const;
export type ReturnReason = (typeof RETURN_REASONS)[number];
export const RETURN_CONDITIONS = ['saleable', 'damaged'] as const;
export type ReturnCondition = (typeof RETURN_CONDITIONS)[number];

export const VOID_REASONS = ['mistake', 'customer_left', 'payment_failed', 'other'] as const;
export type VoidReason = (typeof VOID_REASONS)[number];

/** POS-09: a sold line and what was already returned of it. */
export interface ReturnableLine {
  quantityMilli: bigint;
  netKobo: bigint;
  vatKobo: bigint;
  returnedMilli: bigint;
}

/**
 * POS-09: the refund and its VAT for returning part of a line. Worked on what has been returned so
 * far, so returning a line in parts refunds exactly what it cost. Null when more would come back than
 * was sold, or nothing.
 */
export function returnRefund(
  line: ReturnableLine,
  quantityMilli: bigint,
): { refundKobo: bigint; vatKobo: bigint } | null {
  if (quantityMilli <= 0n || line.returnedMilli + quantityMilli > line.quantityMilli) return null;
  const upTo = (amount: bigint, returned: bigint) => halfUp(amount * returned, line.quantityMilli);
  const after = line.returnedMilli + quantityMilli;
  return {
    refundKobo: upTo(line.netKobo, after) - upTo(line.netKobo, line.returnedMilli),
    vatKobo: upTo(line.vatKobo, after) - upTo(line.vatKobo, line.returnedMilli),
  };
}

/**
 * POS-09: a refund needs a manager's PIN above the cashier's return limit.
 * TODO(PRD-GAP): the PRD gives no default limit; it is ₦0, so every cashier refund needs one.
 */
export function refundNeedsManager(refundKobo: bigint, limitKobo: bigint): boolean {
  return refundKobo > limitKobo;
}

// ---------------------------------------------------------------------------------------------------
// Till close (POS-11, BR-MRT-04)

/** TODO(PRD-GAP): the PRD sets no first till limits; they start as the shifts' (₦1,000 and ₦10,000). */
export const DEFAULT_TILL_THRESHOLDS: VarianceThresholds = {
  tier1Kobo: 1_000_00n,
  tier2Kobo: 10_000_00n,
};

export interface TillCash {
  cashSalesKobo: bigint;
  cashRefundsKobo: bigint;
  /** P1.6: expenses paid from the till. */
  pettyCashKobo: bigint;
  openingFloatKobo: bigint;
}

/** BR-MRT-04: cash sales − cash refunds − petty cash paid from the till + float. */
export function tillExpectedCashKobo(cash: TillCash): bigint {
  return cash.cashSalesKobo - cash.cashRefundsKobo - cash.pettyCashKobo + cash.openingFloatKobo;
}

/** BR-MRT-04, POS-11: the till's difference and who has to accept it, by the till's own limits. */
export function tillVariance(
  declaredKobo: bigint,
  cash: TillCash,
  limits: VarianceThresholds,
): { expectedKobo: bigint; varianceKobo: bigint; band: VarianceBand } {
  const expectedKobo = tillExpectedCashKobo(cash);
  const varianceKobo = cashVarianceKobo(declaredKobo, expectedKobo);
  return { expectedKobo, varianceKobo, band: varianceBand(varianceKobo, limits) };
}

// ---------------------------------------------------------------------------------------------------
// Promotions (POS-06)

export const PROMOTION_KINDS = ['buy_x_get_y', 'fuel_free_item'] as const;
export type PromotionKind = (typeof PROMOTION_KINDS)[number];

export interface Promotion {
  kind: PromotionKind;
  productId: string | null;
  buyQuantityMilli: bigint | null;
  freeProductId: string;
  freeQuantityMilli: bigint;
  minFuelKobo: bigint | null;
  startsAt: Date;
  endsAt: Date;
  cancelledAt: Date | null;
}

/** POS-06: running at an instant: started, not ended, not stopped. */
export function promotionRunning(promotion: Promotion, at: Date): boolean {
  const time = at.getTime();
  if (promotion.cancelledAt && promotion.cancelledAt.getTime() <= time) return false;
  return promotion.startsAt.getTime() <= time && time < promotion.endsAt.getTime();
}

/**
 * POS-06 buy-X-get-Y: how much of the free item, in thousandths of its base unit, a quantity bought
 * earns. Only whole multiples of what must be bought count.
 */
export function buyXGetYFreeMilli(promotion: Promotion, boughtBaseMilli: bigint): bigint {
  if (promotion.kind !== 'buy_x_get_y' || !promotion.buyQuantityMilli) return 0n;
  if (promotion.buyQuantityMilli <= 0n || boughtBaseMilli <= 0n) return 0n;
  return (boughtBaseMilli / promotion.buyQuantityMilli) * promotion.freeQuantityMilli;
}

/** POS-06 free item with fuel: whether a fuel sale earns it ("above ₦N": exactly ₦N does not). */
export function fuelSaleEarnsFreeItem(promotion: Promotion, fuelAmountKobo: bigint): boolean {
  return (
    promotion.kind === 'fuel_free_item' &&
    promotion.minFuelKobo !== null &&
    fuelAmountKobo > promotion.minFuelKobo
  );
}

/**
 * POS-12, BR-SHF-06: the cash of a shift's forecourt mart sales, which its expected cash includes on its
 * own line, worked back from a count of the shift: expected cash less (sales − card − transfer − approved
 * cash expenses, EXP1-03).
 */
export function shiftMartCashKobo(count: {
  expectedSalesKobo: bigint;
  cardKobo: bigint;
  transferKobo: bigint;
  expectedCashKobo: bigint;
  /** EXP1-03: the approved expenses paid from the shift's cash that the count took off. */
  pettyCashKobo?: bigint;
}): bigint {
  return (
    count.expectedCashKobo -
    count.expectedSalesKobo +
    count.cardKobo +
    count.transferKobo +
    (count.pettyCashKobo ?? 0n)
  );
}
