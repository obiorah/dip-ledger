import { describe, expect, it } from 'vitest';
import { effectiveEntitlements, withinLimit } from './entitlements.js';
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
