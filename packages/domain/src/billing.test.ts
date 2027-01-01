import { describe, expect, it } from 'vitest';
import {
  changePrice,
  lagosDate,
  nextChargeAt,
  nextPeriodStart,
  periodEnd,
  periodPrice,
  prorate,
  subscriptionState,
  withVat,
} from './billing.js';

const STARTER = 4_000_000n; // ₦40,000.00
const GROWTH = 7_000_000n;
const lagos = (text: string) => new Date(`${text}+01:00`);

describe('the price of a period', () => {
  const starter = (stations: number, rest = {}) =>
    periodPrice({ pricePerStationKobo: STARTER, stations, interval: 'monthly', ...rest });

  it('BIL-07 a Starter station pays ₦40,000.00 plus ₦3,000.00 VAT: ₦43,000.00 a month', () => {
    expect(withVat(starter(1).netKobo, 750)).toEqual({
      netKobo: 4_000_000n,
      vatRateBp: 750,
      vatKobo: 300_000n,
      totalKobo: 4_300_000n,
    });
  });

  it('BIL-01 a quarter is 5% off three months, and a year costs ten months', () => {
    // 3 × 40,000 = 120,000; 5% = 6,000.
    expect(starter(1, { interval: 'quarterly' })).toMatchObject({
      grossKobo: 12_000_000n,
      intervalDiscountKobo: 600_000n,
      netKobo: 11_400_000n,
    });
    expect(starter(1, { interval: 'annual' })).toMatchObject({
      grossKobo: 48_000_000n,
      intervalDiscountKobo: 8_000_000n,
      netKobo: 40_000_000n,
    });
  });

  it('BIL-10 takes 10% from 10 stations and 15% from 20', () => {
    expect(starter(9).volumeDiscountKobo).toBe(0n);
    // 10 × 40,000 = 400,000; 10% = 40,000.
    expect(starter(10)).toMatchObject({ volumeDiscountKobo: 4_000_000n, netKobo: 36_000_000n });
    expect(starter(19).volumeDiscountBp).toBe(1_000);
    // 20 × 40,000 = 800,000; 15% = 120,000.
    expect(starter(20)).toMatchObject({ volumeDiscountKobo: 12_000_000n, netKobo: 68_000_000n });
  });

  it('BIL-09 BIL-10 a 50% coupon comes off what the volume discount left', () => {
    const coupon = { discount: { kind: 'percent', percentBp: 5_000 }, monthsLeft: 6 } as const;
    // 20 stations: 800,000 − 120,000 = 680,000; half of it is 340,000.
    expect(starter(20, { coupon })).toMatchObject({
      couponDiscountKobo: 34_000_000n,
      couponMonthsUsed: 1,
      netKobo: 34_000_000n,
    });
  });

  it('BIL-09 a coupon covers only the months it has left, and never more than the price', () => {
    const half = { kind: 'percent', percentBp: 5_000 } as const;
    // A year costs 400,000; 6 of its 12 months are covered: half of 200,000.
    expect(
      starter(1, { interval: 'annual', coupon: { discount: half, monthsLeft: 6 } }),
    ).toMatchObject({ couponDiscountKobo: 10_000_000n, couponMonthsUsed: 6, netKobo: 30_000_000n });
    expect(starter(1, { coupon: { discount: half, monthsLeft: 0 } }).couponDiscountKobo).toBe(0n);
    const fixed = { kind: 'fixed', amountKobo: 5_000_000n } as const;
    expect(starter(1, { coupon: { discount: fixed, monthsLeft: 1 } }).netKobo).toBe(0n);
  });
});

describe('periods', () => {
  it('BIL-02 renews on the same day of the month, and on the last day of a shorter one', () => {
    const from31 = (start: string) =>
      lagosDate(periodEnd(lagos(`${start}T00:00:00`), 'monthly', 31));
    expect(from31('2027-01-31')).toBe('2027-02-28');
    expect(from31('2027-02-28')).toBe('2027-03-31');
    expect(lagosDate(periodEnd(lagos('2027-11-15T00:00:00'), 'quarterly', 15))).toBe('2028-02-15');
    expect(periodEnd(lagos('2027-02-05T00:00:00'), 'annual', 5)).toEqual(
      lagos('2028-02-05T00:00:00'),
    );
  });
});

describe('a change in the middle of a period', () => {
  const period = { startsAt: lagos('2027-06-01T00:00:00'), endsAt: lagos('2027-07-01T00:00:00') };

  it('BIL-06 a second station on 16 June pays for 15 of 30 days', () => {
    const one = { pricePerStationKobo: STARTER, stations: 1, interval: 'monthly' } as const;
    expect(changePrice(one, { ...one, stations: 2 }, period, lagos('2027-06-16T14:30:00'))).toBe(
      2_000_000n,
    );
  });

  it('BIL-06 counts Lagos days: 23:30 UTC on the 15th is the 16th in Lagos', () => {
    expect(prorate(3_000_000n, period, new Date('2027-06-15T22:59:00Z'))).toBe(1_600_000n);
    expect(prorate(3_000_000n, period, new Date('2027-06-15T23:30:00Z'))).toBe(1_500_000n);
  });

  it('BR-SUB-05 an upgrade from Starter to Growth pays the difference for the days left', () => {
    const starter = { pricePerStationKobo: STARTER, stations: 3, interval: 'monthly' } as const;
    // 3 × 30,000 = 90,000 a month; 10 of 30 days = 30,000.
    expect(
      changePrice(
        starter,
        { ...starter, pricePerStationKobo: GROWTH },
        period,
        lagos('2027-06-21T08:00:00'),
      ),
    ).toBe(3_000_000n);
  });

  it('BIL-10 the 10th station costs nothing extra, as its discount is as large as its price', () => {
    const nine = { pricePerStationKobo: STARTER, stations: 9, interval: 'monthly' } as const;
    expect(changePrice(nine, { ...nine, stations: 10 }, period, period.startsAt)).toBe(0n);
  });

  it('BR-NUM rounds half a kobo up', () => {
    // 100 kobo × 1 of 30 days = 3.33; × 15 of 30 on 101 = 50.5.
    expect(prorate(100n, period, lagos('2027-06-30T12:00:00'))).toBe(3n);
    expect(prorate(101n, period, lagos('2027-06-16T12:00:00'))).toBe(51n);
  });
});

describe('the state of a subscription', () => {
  const ends = lagos('2027-06-01T00:00:00');
  const at = (text: string) => lagos(text);

  it('BR-SUB-02 a trial without a plan is read-only the moment it ends', () => {
    const trial = {
      status: 'trialing',
      trialEndsAt: ends,
      currentPeriodEndsAt: null,
      suspendedAt: null,
    } as const;
    expect(subscriptionState(trial, at('2027-05-31T23:59:59'))).toEqual({
      status: 'trialing',
      readOnly: false,
      readOnlyAt: ends,
      suspended: false,
    });
    expect(subscriptionState(trial, ends)).toMatchObject({ status: 'read_only', readOnly: true });
  });

  it('BR-SUB-02 a missed renewal has 7 days of grace, then is read-only', () => {
    const active = {
      status: 'active',
      trialEndsAt: null,
      currentPeriodEndsAt: ends,
      suspendedAt: null,
    } as const;
    expect(subscriptionState(active, at('2027-05-31T12:00:00')).status).toBe('active');
    expect(subscriptionState(active, at('2027-06-01T00:00:00'))).toMatchObject({
      status: 'past_due',
      readOnly: false,
    });
    expect(subscriptionState(active, at('2027-06-07T23:59:59')).readOnly).toBe(false);
    expect(subscriptionState(active, at('2027-06-08T00:00:00')).readOnly).toBe(true);
  });

  it('BIL-05 tries a failed charge again on days 3 and 6, then no more', () => {
    expect(nextChargeAt(ends, 0)).toEqual(ends);
    expect(nextChargeAt(ends, 1)).toEqual(at('2027-06-04T00:00:00'));
    expect(nextChargeAt(ends, 2)).toEqual(at('2027-06-07T00:00:00'));
    expect(nextChargeAt(ends, 3)).toBeNull();
  });

  it('BIL-02 a trial keeps its free days, grace is paid for, and read-only days are not', () => {
    const trial = {
      status: 'trialing',
      trialEndsAt: ends,
      currentPeriodEndsAt: null,
      suspendedAt: null,
    } as const;
    expect(nextPeriodStart(trial, at('2027-05-10T10:00:00'))).toEqual(ends);
    const active = {
      status: 'past_due',
      trialEndsAt: null,
      currentPeriodEndsAt: ends,
      suspendedAt: null,
    } as const;
    expect(nextPeriodStart(active, at('2027-06-05T10:00:00'))).toEqual(ends);
    expect(nextPeriodStart(active, at('2027-06-20T10:00:00'))).toEqual(at('2027-06-20T00:00:00'));
  });
});
