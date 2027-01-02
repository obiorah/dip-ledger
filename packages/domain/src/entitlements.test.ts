import { describe, expect, it } from 'vitest';
import {
  effectiveEntitlements,
  platformAiCapFor,
  TRIAL_CAPS,
  tenantLimit,
  tenantLimits,
  withinLimit,
  type PlatformAiCapVersion,
} from './entitlements.js';
import { isInviteCode, isSimplePin, isValidPin, normaliseInviteCode } from './auth-rules.js';

describe('effective entitlements', () => {
  it('BIL-08 grants nothing without a source', () => {
    const result = effectiveEntitlements([]);
    expect(result.features['forecourt.shifts']).toBe(false);
    expect(result.limits.users).toBe(0n);
  });

  it('BIL-12 turns a feature on if any source does and keeps the most generous limit', () => {
    const plan = { features: { 'forecourt.shifts': true }, limits: { users: 10n, stations: 3n } };
    const addon = { features: { 'mart.pos': true }, limits: { users: 25n } };
    const override = { features: { 'forecourt.shifts': false }, limits: { stations: null } };
    const result = effectiveEntitlements([plan, addon, override]);
    expect(result.features).toEqual({ 'forecourt.shifts': true, 'mart.pos': true });
    expect(result.limits.users).toBe(25n);
    expect(result.limits.stations).toBeNull();
    expect(result.limits.devices).toBe(0n);
  });

  it('BIL-12 keeps unlimited even when a later source sets a number', () => {
    const result = effectiveEntitlements([
      { features: {}, limits: { users: null } },
      { features: {}, limits: { users: 5n } },
    ]);
    expect(result.limits.users).toBeNull();
  });

  it('BR-SUB-01 a trial gives 3 stations although its plan gives unlimited ones', () => {
    const growth = { features: { 'mart.pos': true }, limits: { stations: null, users: 40n } };
    const trial = effectiveEntitlements([{ ...growth, caps: TRIAL_CAPS }]);
    expect(trial.limits.stations).toBe(3n);
    expect(trial.limits.users).toBe(40n);
    expect(trial.features['mart.pos']).toBe(true);
    expect(effectiveEntitlements([growth]).limits.stations).toBeNull();
  });

  it('BR-SUB-01 BR-SUB-11 a cap never raises a smaller limit, and an override can still give more', () => {
    const small = { features: {}, limits: { stations: 2n }, caps: TRIAL_CAPS };
    expect(effectiveEntitlements([small]).limits.stations).toBe(2n);
    const trial = { features: {}, limits: { stations: null }, caps: TRIAL_CAPS };
    const override = { features: {}, limits: { stations: 5n } };
    expect(effectiveEntitlements([trial, override]).limits.stations).toBe(5n);
    expect(effectiveEntitlements([override, trial]).limits.stations).toBe(5n);
  });

  it('BIL-08 allows creating up to the limit and none past it', () => {
    expect(withinLimit(3n, 2n)).toBe(true);
    expect(withinLimit(3n, 3n)).toBe(false);
    expect(withinLimit(3n, 5n)).toBe(false);
    expect(withinLimit(null, 1_000_000n)).toBe(true);
  });
});

describe('per-station limits', () => {
  it('BIL-12 multiplies users, devices and the AI cap by the station count', () => {
    // Growth: 40 users and 8 devices per station; a tenant with 3 stations gets 120 and 24.
    expect(tenantLimit('users', 40n, 3n)).toBe(120n);
    expect(tenantLimit('devices', 8n, 3n)).toBe(24n);
    expect(tenantLimit('ai_monthly_cap_kobo', 500000n, 2n)).toBe(1000000n);
  });

  it('BIL-12 keeps storage and API calls per tenant, and unlimited stays unlimited', () => {
    expect(tenantLimit('storage_gb', 25n, 3n)).toBe(25n);
    expect(tenantLimit('api_calls_per_day', 5000n, 3n)).toBe(5000n);
    expect(tenantLimit('users', null, 3n)).toBeNull();
    expect(tenantLimit('stations', null, 3n)).toBeNull();
  });

  it('BIL-12 counts a tenant with no station yet as one station', () => {
    expect(tenantLimit('users', 15n, 0n)).toBe(15n);
    expect(tenantLimit('devices', 3n, 1n)).toBe(3n);
  });

  it('BIL-12 scales a whole limit set', () => {
    const starter = {
      stations: null,
      users: 15n,
      devices: 3n,
      ai_monthly_cap_kobo: 0n,
      storage_gb: 5n,
      api_calls_per_day: 0n,
    };
    expect(tenantLimits(starter, 2n)).toEqual({ ...starter, users: 30n, devices: 6n });
  });
});

describe('invite codes and PINs', () => {
  it('PLT-04 accepts an 8-character code typed with spaces, dashes or lower case', () => {
    expect(normaliseInviteCode('abcd-2345')).toBe('ABCD2345');
    expect(isInviteCode('abcd 2345')).toBe(true);
    expect(isInviteCode('ABCD234')).toBe(false);
    expect(isInviteCode('ABCD2340')).toBe(false); // 0 is not in the alphabet
  });

  it('PLT-05 accepts a PIN of 4 to 6 digits only', () => {
    expect(isValidPin('1234')).toBe(true);
    expect(isValidPin('123456')).toBe(true);
    expect(isValidPin('123')).toBe(false);
    expect(isValidPin('1234567')).toBe(false);
    expect(isValidPin('12a4')).toBe(false);
  });

  it('PLT-05 a PIN that is easy to guess is too simple to choose', () => {
    for (const pin of [
      ...['0000', '7777', '55555', '999999'],
      ...['1234', '4321', '6789', '7890', '0987', '0123', '23456', '654321'],
      ...['1212', '9090', '12121', '121212'],
      ...['1950', '1987', '2000', '2030'],
    ])
      expect(isSimplePin(pin), pin).toBe(true);
    for (const pin of ['4826', '1243', '1357', '2468', '1221', '1949', '2031', '19870', '112233'])
      expect(isSimplePin(pin), pin).toBe(false);
  });
});

describe('platform-wide AI cap (ADM-12)', () => {
  const day = (n: number) => new Date(Date.UTC(2027, 0, 1) + n * 86_400_000);
  const version = (
    valueKobo: bigint,
    effective: number,
    extra: Partial<PlatformAiCapVersion> = {},
  ): PlatformAiCapVersion => ({
    valueKobo,
    effectiveAt: day(effective),
    noticeSentAt: null,
    grandfather: false,
    createdAt: day(effective),
    ...extra,
  });

  it('ADM-12 is 0 until the platform admin sets a value (fail closed)', () => {
    expect(platformAiCapFor([], { startedAt: day(0), currentPeriodStartedAt: null }, day(5))).toBe(
      0n,
    );
    // A value that takes effect in the future does not apply yet.
    const future = [version(500_000n, 10)];
    expect(
      platformAiCapFor(future, { startedAt: day(0), currentPeriodStartedAt: null }, day(5)),
    ).toBe(0n);
  });

  it('ADM-12 a new subscriber gets the latest value in effect when the add-on started', () => {
    const versions = [version(500_000n, 0), version(300_000n, 10, { noticeSentAt: day(0) })];
    const terms = { startedAt: day(12), currentPeriodStartedAt: null };
    expect(platformAiCapFor(versions, terms, day(20))).toBe(300_000n);
  });

  it('ADM-12 BR-SUB-07 a higher value reaches existing subscribers at once', () => {
    const versions = [version(500_000n, 0), version(800_000n, 10)];
    const terms = { startedAt: day(1), currentPeriodStartedAt: null };
    expect(platformAiCapFor(versions, terms, day(9))).toBe(500_000n);
    expect(platformAiCapFor(versions, terms, day(10))).toBe(800_000n);
  });

  it('ADM-12 BR-SUB-08 a lower value waits for a renewal 30 days after notice', () => {
    const versions = [version(500_000n, 0), version(300_000n, 10, { noticeSentAt: day(5) })];
    // Mid-period: never.
    expect(
      platformAiCapFor(versions, { startedAt: day(1), currentPeriodStartedAt: null }, day(60)),
    ).toBe(500_000n);
    // A renewal 20 days after notice is too early.
    expect(
      platformAiCapFor(versions, { startedAt: day(1), currentPeriodStartedAt: day(25) }, day(30)),
    ).toBe(500_000n);
    // The first renewal at least 30 days after notice applies it.
    expect(
      platformAiCapFor(versions, { startedAt: day(1), currentPeriodStartedAt: day(35) }, day(40)),
    ).toBe(300_000n);
  });

  it('ADM-12 BR-SUB-08 a lower value without notice, or grandfathered, never reaches existing subscribers', () => {
    const renewedLate = { startedAt: day(1), currentPeriodStartedAt: day(200) };
    expect(
      platformAiCapFor([version(500_000n, 0), version(300_000n, 10)], renewedLate, day(210)),
    ).toBe(500_000n);
    const grandfathered = [
      version(500_000n, 0),
      version(300_000n, 10, { noticeSentAt: day(5), grandfather: true }),
    ];
    expect(platformAiCapFor(grandfathered, renewedLate, day(210))).toBe(500_000n);
    // A subscriber who starts after it gets the new value.
    expect(
      platformAiCapFor(
        grandfathered,
        { startedAt: day(11), currentPeriodStartedAt: null },
        day(210),
      ),
    ).toBe(300_000n);
  });

  it('ADM-12 two values effective at the same time: the one created later wins', () => {
    const versions = [
      version(900_000n, 0, { createdAt: day(-1) }),
      version(400_000n, 0, { createdAt: day(-2) }),
    ];
    expect(
      platformAiCapFor(versions, { startedAt: day(3), currentPeriodStartedAt: null }, day(4)),
    ).toBe(900_000n);
  });
});
