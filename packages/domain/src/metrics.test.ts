import { describe, expect, it } from 'vitest';
import { lagosMidnight } from './billing.js';
import { overLimits } from './entitlements.js';
import {
  metricMonths,
  monthlyRevenueAt,
  monthMetrics,
  type BusinessHistory,
  type PaidBill,
} from './metrics.js';

const day = lagosMidnight;
const period = (from: string, to: string, naira: number, months = 1): PaidBill => ({
  whole: true,
  netKobo: BigInt(naira * 100),
  months,
  startsAt: day(from),
  endsAt: day(to),
  madeAt: day(from),
  paidAt: day(from),
});
const business = (given: Partial<BusinessHistory> = {}): BusinessHistory => ({
  createdAt: day('2026-12-01'),
  trialEndsAt: day('2026-12-31'),
  cancelled: false,
  suspendedAt: null,
  bills: [],
  stations: [{ createdAt: day('2026-12-01'), archivedAt: null }],
  ...given,
});

describe('ADM-07 what a business pays for a month', () => {
  it('ADM-07 counts a year for a twelfth in each of its months', () => {
    const yearly = business({ bills: [period('2027-01-01', '2028-01-01', 700_000, 12)] });
    expect(monthlyRevenueAt(yearly, day('2027-06-15'))).toBe(5_833_333n); // ₦58,333.33
  });

  it('ADM-07 a change in the middle counts for a whole month from the day it is paid', () => {
    // A second station at ₦70,000, for the 10 days left of 31: ₦22,580.65.
    const change: PaidBill = {
      ...period('2027-01-01', '2027-02-01', 0),
      whole: false,
      netKobo: 2_258_065n,
      madeAt: day('2027-01-22'),
      paidAt: day('2027-01-23'),
    };
    const grown = business({ bills: [period('2027-01-01', '2027-02-01', 70_000), change] });
    expect(monthlyRevenueAt(grown, day('2027-01-22'))).toBe(7_000_000n);
    expect(monthlyRevenueAt(grown, day('2027-01-23'))).toBe(14_000_002n); // to the kobo of the proration
  });

  it('ADM-07 a missed renewal counts for 7 more days, a plan that was ended does not', () => {
    const bills = [period('2027-01-01', '2027-02-01', 70_000)];
    expect(monthlyRevenueAt(business({ bills }), day('2027-02-07'))).toBe(7_000_000n);
    expect(monthlyRevenueAt(business({ bills }), day('2027-02-08'))).toBeNull();
    expect(monthlyRevenueAt(business({ bills, cancelled: true }), day('2027-02-01'))).toBeNull();
  });
});

describe('ADM-07 a month', () => {
  const now = day('2027-03-01');
  const stays = business({
    bills: [period('2027-01-01', '2027-02-01', 70_000), period('2027-02-01', '2027-03-01', 40_000)],
    stations: [
      { createdAt: day('2026-12-01'), archivedAt: null },
      { createdAt: day('2026-12-01'), archivedAt: day('2027-02-10') },
    ],
  });
  const leaves = business({ bills: [period('2027-01-01', '2027-02-01', 30_000)] });
  const neverPaid = business({ trialEndsAt: day('2027-01-15') });
  const onTrial = business({ createdAt: day('2027-02-20'), trialEndsAt: day('2027-03-22') });
  const all = [stays, leaves, neverPaid, onTrial];

  it('ADM-07 MRR, active businesses and stations stand at the end of the month', () => {
    expect(monthMetrics(all, '2027-01', now)).toMatchObject({
      running: false,
      mrrKobo: 10_000_000n,
      payingBusinesses: 2,
      activeBusinesses: 2,
      activeStations: 3,
    });
    expect(monthMetrics(all, '2027-02', now)).toMatchObject({
      mrrKobo: 4_000_000n,
      payingBusinesses: 1,
      activeBusinesses: 2, // one pays, one is on trial
      activeStations: 2, // the archived one is left out
    });
  });

  it('ADM-07 churn is of those that paid when the month began; paying less counts for revenue only', () => {
    expect(monthMetrics(all, '2027-02', now)).toMatchObject({
      lostBusinesses: 1,
      logoChurnBp: 5_000,
      lostKobo: 6_000_000n, // ₦30,000 gone and ₦30,000 less
      revenueChurnBp: 6_000,
    });
    expect(monthMetrics(all, '2027-01', now)).toMatchObject({ logoChurnBp: null, lostKobo: 0n });
  });

  it('ADM-07 conversion is of the trials that ended in the month', () => {
    expect(monthMetrics(all, '2026-12', now)).toMatchObject({
      trialsEnded: 2,
      conversionBp: 10_000,
    });
    expect(monthMetrics(all, '2027-01', now)).toMatchObject({ trialsEnded: 1, conversionBp: 0 });
    // Still running: not counted yet.
    expect(monthMetrics(all, '2027-03', now)).toMatchObject({ trialsEnded: 0, conversionBp: null });
  });

  it('ADM-07 a suspended business pays but is not active', () => {
    const suspended = { ...stays, suspendedAt: day('2027-02-05') };
    expect(monthMetrics([suspended], '2027-02', now)).toMatchObject({
      payingBusinesses: 1,
      activeBusinesses: 0,
      activeStations: 0,
    });
  });

  it('ADM-07 the months go back to the first business, in Lagos', () => {
    const at = new Date('2027-02-28T23:30:00Z'); // 1 March in Lagos
    expect(metricMonths(day('2026-12-20'), at, 12)).toEqual([
      '2027-03',
      '2027-02',
      '2027-01',
      '2026-12',
    ]);
    expect(metricMonths(day('2020-01-01'), at, 12)).toHaveLength(12);
    expect(metricMonths(null, at, 12)).toEqual(['2027-03']);
  });
});

describe('BR-SUB-09', () => {
  it('BR-SUB-09 names the limits the business is above, never an unlimited one', () => {
    const limits = {
      stations: null,
      users: 15n,
      devices: 3n,
      ai_monthly_cap_kobo: 0n,
      storage_gb: 0n,
      api_calls_per_day: 0n,
    };
    expect(overLimits(limits, { stations: 9n, users: 18n, devices: 3n })).toEqual([
      { key: 'users', used: 18n, allowed: 15n },
    ]);
  });
});
