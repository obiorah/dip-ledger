// Dip Ledger's own subscriptions (BIL, BR-SUB): what a period costs, what a change in the middle of one costs,
// and when a business that has not paid becomes read-only. All money is bigint kobo; periods are whole days in
// Lagos, where the day starts at midnight (there is no daylight saving).
import { divideHalfUp } from './money.js';

export const DAY_MS = 86_400_000;
const LAGOS_MS = 3_600_000;
const FULL_BP = 10_000n;

/** BIL-01. */
export const BILLING_INTERVALS = ['monthly', 'quarterly', 'annual'] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];
export const INTERVAL_MONTHS: Readonly<Record<BillingInterval, number>> = {
  monthly: 1,
  quarterly: 3,
  annual: 12,
};

/** BIL-10: the discount on the whole station quantity, highest first. */
export const VOLUME_DISCOUNTS = [
  { fromStations: 20, discountBp: 1_500 },
  { fromStations: 10, discountBp: 1_000 },
] as const;

/** BR-SUB-02: days after a failed renewal before the business becomes read-only. */
export const GRACE_DAYS = 7;
/** BIL-05: the days after a failed renewal on which the owner is told, and the charge is tried again. */
export const DUNNING_DAYS = [0, 3, 6] as const;

/** BIL-09: a percentage (in basis points) or a fixed amount off each month. */
export type CouponDiscount =
  { kind: 'percent'; percentBp: number } | { kind: 'fixed'; amountKobo: bigint };

export interface PeriodPriceInput {
  /** The plan version's price per station per month, without VAT. */
  pricePerStationKobo: bigint;
  stations: number;
  interval: BillingInterval;
  /** monthsLeft: how many more months the coupon gives its discount. */
  coupon?: { discount: CouponDiscount; monthsLeft: number } | null;
}

/** What one period costs, before VAT, with each discount on its own line. */
export interface PeriodPrice {
  /** Stations × price × the months in the period. */
  grossKobo: bigint;
  /** BIL-01: 5% off a quarter; a year at 10 months' price. */
  intervalDiscountKobo: bigint;
  volumeDiscountKobo: bigint;
  volumeDiscountBp: number;
  couponDiscountKobo: bigint;
  /** Coupon months this period uses up. */
  couponMonthsUsed: number;
  netKobo: bigint;
}

export function volumeDiscountBp(stations: number): number {
  return VOLUME_DISCOUNTS.find((step) => stations >= step.fromStations)?.discountBp ?? 0;
}

const share = (amount: bigint, bp: number) => divideHalfUp(amount * BigInt(bp), FULL_BP);

/**
 * BIL-01, BIL-09, BIL-10: the price of one period.
 *
 * TODO(PRD-GAP): BIL-09 and BIL-10 don't say in which order discounts go. Each is taken from what the one before
 * left: interval, then volume, then coupon. So two percentages never add up to more than either intends, and a
 * fixed coupon comes off the price the customer sees. A coupon that ends inside a period covers only its months.
 */
export function periodPrice({
  pricePerStationKobo,
  stations,
  interval,
  coupon,
}: PeriodPriceInput): PeriodPrice {
  if (!Number.isInteger(stations) || stations < 1)
    throw new RangeError('A subscription has at least one station');
  const months = INTERVAL_MONTHS[interval];
  const monthly = pricePerStationKobo * BigInt(stations);
  const grossKobo = monthly * BigInt(months);
  const intervalDiscountKobo =
    interval === 'annual' ? monthly * 2n : interval === 'quarterly' ? share(grossKobo, 500) : 0n;
  const afterInterval = grossKobo - intervalDiscountKobo;
  const bp = volumeDiscountBp(stations);
  const volumeDiscountKobo = share(afterInterval, bp);
  const afterVolume = afterInterval - volumeDiscountKobo;

  const couponMonthsUsed = coupon ? Math.max(0, Math.min(coupon.monthsLeft, months)) : 0;
  let couponDiscountKobo = 0n;
  if (coupon && couponMonthsUsed > 0) {
    const covered = divideHalfUp(afterVolume * BigInt(couponMonthsUsed), BigInt(months));
    const discount =
      coupon.discount.kind === 'percent'
        ? share(covered, coupon.discount.percentBp)
        : coupon.discount.amountKobo * BigInt(couponMonthsUsed);
    couponDiscountKobo = discount > covered ? covered : discount;
  }
  return {
    grossKobo,
    intervalDiscountKobo,
    volumeDiscountKobo,
    volumeDiscountBp: bp,
    couponDiscountKobo,
    couponMonthsUsed,
    netKobo: afterVolume - couponDiscountKobo,
  };
}

/** BIL-07: VAT on top, as its own line (decided by Obiorah, 1 Jan 2027: plan prices are without VAT). */
export function withVat(netKobo: bigint, rateBp: number) {
  const vatKobo = share(netKobo, rateBp);
  return { netKobo, vatRateBp: rateBp, vatKobo, totalKobo: netKobo + vatKobo };
}

// ---- Periods

/** The Lagos date of an instant, as YYYY-MM-DD. */
export const lagosDate = (at: Date): string =>
  new Date(at.getTime() + LAGOS_MS).toISOString().slice(0, 10);

/** Midnight in Lagos at the start of a date. */
export const lagosMidnight = (date: string): Date =>
  new Date(Date.parse(`${date}T00:00:00.000Z`) - LAGOS_MS);

/** Whole days from one instant's Lagos date to another's. */
export function daysBetween(from: Date, to: Date): number {
  return Math.round(
    (Date.parse(`${lagosDate(to)}T00:00:00Z`) - Date.parse(`${lagosDate(from)}T00:00:00Z`)) /
      DAY_MS,
  );
}

/**
 * When the period that starts at `start` ends: the same day of the month, 1, 3 or 12 months on, at midnight in
 * Lagos. `anchorDay` is the day of the month the subscription began on, so that one begun on the 31st renews on
 * 28 February and then on 31 March again.
 */
export function periodEnd(start: Date, interval: BillingInterval, anchorDay: number): Date {
  const [year, month] = lagosDate(start).split('-').map(Number) as [number, number];
  const target = month - 1 + INTERVAL_MONTHS[interval];
  const lastDay = new Date(Date.UTC(year, target + 1, 0)).getUTCDate();
  const end = new Date(Date.UTC(year, target, Math.min(anchorDay, lastDay)));
  return lagosMidnight(end.toISOString().slice(0, 10));
}

/**
 * BIL-06, BR-SUB-05: the part of a period's price for the days left, today included. Before the period starts it
 * is the whole price.
 */
export function prorate(
  amountKobo: bigint,
  period: { startsAt: Date; endsAt: Date },
  now: Date,
): bigint {
  const days = daysBetween(period.startsAt, period.endsAt);
  const left = Math.min(days, Math.max(0, daysBetween(now, period.endsAt)));
  if (days <= 0) throw new RangeError('A period has at least one day');
  return divideHalfUp(amountKobo * BigInt(left), BigInt(days));
}

/**
 * BIL-06, BR-SUB-05: what a change in the middle of a period costs: the difference between the two prices for the
 * days left. Never below 0: the 10th station brings a volume discount that can make the new price lower.
 */
export function changePrice(
  before: PeriodPriceInput,
  after: PeriodPriceInput,
  period: { startsAt: Date; endsAt: Date },
  now: Date,
): bigint {
  const difference = periodPrice(after).netKobo - periodPrice(before).netKobo;
  return difference > 0n ? prorate(difference, period, now) : 0n;
}

// ---- State

/** BIL-04. */
export const SUBSCRIPTION_STATUSES = [
  'trialing',
  'active',
  'past_due',
  'read_only',
  'cancelled',
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export interface SubscriptionDates {
  status: SubscriptionStatus;
  trialEndsAt: Date | null;
  currentPeriodEndsAt: Date | null;
  /** ADM-04: when a platform admin suspended the business. */
  suspendedAt: Date | null;
}

export interface SubscriptionState {
  status: SubscriptionStatus;
  /** BR-SUB-03: no new shifts, tills, orders or price changes. */
  readOnly: boolean;
  /** ADM-04: read-only because a platform admin suspended it; paying does not change that. */
  suspended: boolean;
  /** When it becomes read-only if nothing is paid; null when it already is, or no date is set. */
  readOnlyAt: Date | null;
}

/**
 * BR-SUB-02: where a subscription stands now. Worked out from its dates, not only from the stored status, so a
 * business becomes read-only on time even when the worker that stores the new status is late.
 */
export function subscriptionState(dates: SubscriptionDates, now: Date): SubscriptionState {
  const state = stateByDates(dates, now);
  // TODO(PRD-GAP): ADM-04 does not say what a suspended business can still do. Default: what a read-only one can.
  return dates.suspendedAt
    ? { ...state, readOnly: true, readOnlyAt: null, suspended: true }
    : { ...state, suspended: false };
}

function stateByDates(
  { status, trialEndsAt, currentPeriodEndsAt }: SubscriptionDates,
  now: Date,
): Omit<SubscriptionState, 'suspended'> {
  const blocked = (is: SubscriptionStatus) => ({ status: is, readOnly: true, readOnlyAt: null });
  if (status === 'read_only' || status === 'cancelled') return blocked(status);
  if (status === 'trialing') {
    if (trialEndsAt && now >= trialEndsAt) return blocked('read_only');
    return { status, readOnly: false, readOnlyAt: trialEndsAt };
  }
  if (!currentPeriodEndsAt) return { status, readOnly: false, readOnlyAt: null };
  const graceEndsAt = new Date(currentPeriodEndsAt.getTime() + GRACE_DAYS * DAY_MS);
  if (now >= graceEndsAt) return blocked('read_only');
  if (now >= currentPeriodEndsAt)
    return { status: 'past_due', readOnly: false, readOnlyAt: graceEndsAt };
  return { status, readOnly: false, readOnlyAt: graceEndsAt };
}

/**
 * The period a payment buys. A trial keeps its free days: the paid period starts when the trial ends. A renewal
 * paid within the grace days follows on from the last period; one paid after the business was read-only starts
 * today, because those days could not be used.
 *
 * TODO(PRD-GAP): the PRD does not say from when a period runs in these three cases.
 */
export function nextPeriodStart(subscription: SubscriptionDates, now: Date): Date {
  const today = lagosMidnight(lagosDate(now));
  // Nothing can be paid while it is suspended, and a suspension does not shorten what was paid for.
  const state = stateByDates(subscription, now);
  if (state.readOnly) return today;
  if (state.status === 'trialing')
    return subscription.trialEndsAt ? lagosMidnight(lagosDate(subscription.trialEndsAt)) : today;
  return subscription.currentPeriodEndsAt ?? today;
}

/** BIL-05: when a failed charge is tried again: after as many failures as there are days, not again. */
export function nextChargeAt(dueAt: Date, failedCharges: number): Date | null {
  const day = DUNNING_DAYS[failedCharges];
  return day === undefined ? null : new Date(dueAt.getTime() + day * DAY_MS);
}
