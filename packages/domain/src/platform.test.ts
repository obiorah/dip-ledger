import { describe, expect, it } from 'vitest';
import { nextPeriodStart, subscriptionState } from './billing.js';
import {
  businessVerification,
  licenceTypeOf,
  overrideNoticeAt,
  overrideText,
  trialEndRefusal,
} from './platform.js';

const at = (day: string) => new Date(`${day}T00:00:00+01:00`);
const bytes = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));

describe('ONB-06 the licence file', () => {
  it('ONB-06 knows a file by its first bytes and takes only a PDF, a JPEG or a PNG', () => {
    expect(licenceTypeOf(bytes('%PDF-1.7'))).toBe('application/pdf');
    expect(licenceTypeOf(bytes('\xff\xd8\xff\xe0'))).toBe('image/jpeg');
    expect(licenceTypeOf(bytes('\x89PNG\r\n\x1a\n'))).toBe('image/png');
    for (const other of ['<html>', 'PK\x03\x04', '<svg xml', '', '%PD'])
      expect(licenceTypeOf(bytes(other))).toBeNull();
  });
  it('ADM-02 sums up the stations: what needs somebody first, verified only when all are', () => {
    expect(businessVerification([])).toBe('unverified');
    expect(businessVerification(['verified', 'pending', 'rejected'])).toBe('pending');
    expect(businessVerification(['verified', 'rejected'])).toBe('rejected');
    expect(businessVerification(['verified', 'unverified'])).toBe('unverified');
    expect(businessVerification(['verified', 'verified'])).toBe('verified');
  });
});

describe('ADM-11 overrides', () => {
  it('ADM-11 tells 14 days before the end, and at once when it is shorter than that', () => {
    const expiresAt = at('2027-03-31');
    expect(overrideNoticeAt({ createdAt: at('2027-01-01'), expiresAt })).toEqual(at('2027-03-17'));
    expect(overrideNoticeAt({ createdAt: at('2027-03-25'), expiresAt })).toEqual(at('2027-03-25'));
  });
  it('ADM-11 says what it gives, per station where the plan counts per station', () => {
    expect(overrideText({ key: 'users', value: 60n })).toBe('Users: 60 a station');
    expect(overrideText({ key: 'stations', value: null })).toBe('Stations: unlimited');
    expect(overrideText({ key: 'ai_monthly_cap_kobo', value: 2_500_000n })).toBe(
      'AI use a month: ₦25,000 a station',
    );
    expect(overrideText({ key: 'mart.pos', value: null })).toBe('Mart till');
  });
});

describe('ADM-04 what an admin does', () => {
  const trial = {
    status: 'trialing' as const,
    trialEndsAt: at('2027-01-31'),
    currentPeriodEndsAt: null,
    suspendedAt: null,
  };
  it('ADM-04 gives a trial more days, never fewer, and never to a business that pays', () => {
    const now = at('2027-01-20');
    const on = { trialEndsAt: trial.trialEndsAt, paysForPlan: false };
    expect(trialEndRefusal(on, at('2027-02-14'), now)).toBeNull();
    expect(trialEndRefusal(on, at('2027-01-25'), now)).toMatch(/after the trial/);
    expect(trialEndRefusal(on, at('2028-02-01'), now)).toMatch(/365/);
    expect(trialEndRefusal({ ...on, paysForPlan: true }, at('2027-02-14'), now)).toMatch(/not on/);
    // One that has ended can run again.
    expect(trialEndRefusal(on, at('2027-03-10'), at('2027-03-01'))).toBeNull();
  });
  it('ADM-04 a suspended business is read-only whatever it has paid, and loses no paid day', () => {
    const paid = {
      status: 'active' as const,
      trialEndsAt: null,
      currentPeriodEndsAt: at('2027-06-01'),
      suspendedAt: at('2027-05-10'),
    };
    const now = at('2027-05-12');
    expect(subscriptionState(paid, now)).toEqual({
      status: 'active',
      readOnly: true,
      readOnlyAt: null,
      suspended: true,
    });
    expect(subscriptionState({ ...paid, suspendedAt: null }, now)).toMatchObject({
      readOnly: false,
      suspended: false,
    });
    expect(nextPeriodStart(paid, now)).toEqual(at('2027-06-01'));
  });
});
