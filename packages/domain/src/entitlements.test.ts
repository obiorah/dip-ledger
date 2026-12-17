import { describe, expect, it } from 'vitest';
import { effectiveEntitlements, tenantLimit, tenantLimits, withinLimit } from './entitlements.js';
import { isInviteCode, isValidPin, normaliseInviteCode } from './auth-rules.js';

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
});
