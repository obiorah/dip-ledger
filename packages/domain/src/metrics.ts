// ADM-07: how Dip Ledger itself is doing, from what businesses paid. Nothing is stored for it: every month is worked
// out again from the paid bills, so a correction counts at once.
import { daysBetween, GRACE_DAYS, lagosDate, lagosMidnight } from './billing.js';
import { divideHalfUp } from './money.js';

const DAY_MS = 86_400_000;
const FULL_BP = 10_000n;

export interface PaidBill {
  /** A whole period (subscribe, renewal), or something added in the middle of one. */
  whole: boolean;
  /** Without VAT, after every discount. */
  netKobo: bigint;
  /** The months its period has. */
  months: number;
  startsAt: Date;
  endsAt: Date;
  /** When it was worked out: a change pays for the days left from here. */
  madeAt: Date;
  paidAt: Date;
}

export interface BusinessHistory {
  createdAt: Date;
  trialEndsAt: Date | null;
  /** The owner ended it: no days of grace after the last period. */
  cancelled: boolean;
  suspendedAt: Date | null;
  bills: readonly PaidBill[];
  stations: readonly { createdAt: Date; archivedAt: Date | null }[];
}

/**
 * What a business pays for a month at one moment, or null when it does not pay. A period counts for its month's share
 * of what was really paid, so discounts and coupons are off. A missed renewal still counts for the days of grace.
 */
export function monthlyRevenueAt(business: BusinessHistory, at: Date): bigint | null {
  const grace = business.cancelled ? 0 : GRACE_DAYS * DAY_MS;
  const period = business.bills
    .filter((bill) => bill.whole && bill.startsAt <= at)
    .sort((a, b) => b.startsAt.getTime() - a.startsAt.getTime())[0];
  if (!period || at.getTime() >= period.endsAt.getTime() + grace) return null;
  let kobo = divideHalfUp(period.netKobo, BigInt(period.months));
  for (const change of business.bills) {
    if (change.whole || change.paidAt > at) continue;
    if (change.startsAt.getTime() !== period.startsAt.getTime()) continue;
    // It paid for the days left; for a whole month it is worth this much more.
    const days = daysBetween(change.startsAt, change.endsAt);
    const left = Math.min(days, Math.max(1, daysBetween(change.madeAt, change.endsAt)));
    kobo += divideHalfUp(change.netKobo * BigInt(days), BigInt(left) * BigInt(change.months));
  }
  return kobo;
}

const onTrial = (business: BusinessHistory, at: Date) =>
  business.createdAt <= at && business.trialEndsAt !== null && at < business.trialEndsAt;

export interface MonthMetrics {
  /** YYYY-MM, in Lagos. */
  month: string;
  /** The running month, up to now. */
  running: boolean;
  /** At the end of the month. */
  mrrKobo: bigint;
  payingBusinesses: number;
  /** Paying or on trial, and not suspended. */
  activeBusinesses: number;
  /** Their stations that are not archived. */
  activeStations: number;
  /** Trials that ended in the month, and how many of those businesses have paid for a plan, then or later. */
  trialsEnded: number;
  trialsConverted: number;
  conversionBp: number | null;
  /** Businesses that paid when the month began and no longer do at its end. */
  lostBusinesses: number;
  logoChurnBp: number | null;
  /** What the businesses that paid when the month began pay less at its end: gone, or on less. */
  lostKobo: bigint;
  revenueChurnBp: number | null;
}

const share = (part: bigint, whole: bigint) =>
  whole > 0n ? Number(divideHalfUp(part * FULL_BP, whole)) : null;

export function monthMetrics(
  businesses: readonly BusinessHistory[],
  month: string,
  now: Date,
): MonthMetrics {
  const start = lagosMidnight(`${month}-01`);
  const next = lagosMidnight(`${monthAfter(month)}-01`);
  const running = now < next;
  const before = new Date(start.getTime() - 1);
  const end = running ? now : new Date(next.getTime() - 1);

  let [mrrKobo, startedWith, lostKobo] = [0n, 0n, 0n];
  let [paying, paidBefore, lost, active, stations, ended, converted] = [0, 0, 0, 0, 0, 0, 0];
  for (const business of businesses) {
    const was = monthlyRevenueAt(business, before);
    const is = monthlyRevenueAt(business, end);
    if (is !== null) {
      paying += 1;
      mrrKobo += is;
    }
    if (was !== null) {
      paidBefore += 1;
      startedWith += was;
      if (is === null) lost += 1;
      if (was > (is ?? 0n)) lostKobo += was - (is ?? 0n);
    }
    const suspended = business.suspendedAt !== null && business.suspendedAt <= end;
    if (!suspended && (is !== null || onTrial(business, end))) {
      active += 1;
      stations += business.stations.filter(
        ({ createdAt, archivedAt }) =>
          createdAt <= end && (archivedAt === null || archivedAt > end),
      ).length;
    }
    const { trialEndsAt } = business;
    if (trialEndsAt && trialEndsAt >= start && trialEndsAt < next && trialEndsAt <= now) {
      ended += 1;
      if (business.bills.some((bill) => bill.whole)) converted += 1;
    }
  }
  return {
    month,
    running,
    mrrKobo,
    payingBusinesses: paying,
    activeBusinesses: active,
    activeStations: stations,
    trialsEnded: ended,
    trialsConverted: converted,
    conversionBp: share(BigInt(converted), BigInt(ended)),
    lostBusinesses: lost,
    logoChurnBp: share(BigInt(lost), BigInt(paidBefore)),
    lostKobo,
    revenueChurnBp: share(lostKobo, startedWith),
  };
}

const moved = (month: string, by: number) => {
  const [year, number] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, number - 1 + by, 1)).toISOString().slice(0, 7);
};
const monthAfter = (month: string) => moved(month, 1);

/** The running month and those before it, newest first, back to the first business but at most `count`. */
export function metricMonths(first: Date | null, now: Date, count: number): string[] {
  const from = lagosDate(first ?? now).slice(0, 7);
  const thisMonth = lagosDate(now).slice(0, 7);
  return Array.from({ length: count }, (_, back) => moved(thisMonth, -back)).filter(
    (month, back) => back === 0 || month >= from,
  );
}
