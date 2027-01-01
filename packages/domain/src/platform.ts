// ADM-02, ADM-04, ADM-11, ONB-06: what the platform console shows and decides, as plain rules.
import {
  FEATURE_NAMES,
  LIMIT_NAMES,
  isFeatureKey,
  isLimitKey,
  isPerStationLimit,
} from './entitlements.js';
import { DAY_MS, daysBetween } from './billing.js';

// ---- ONB-06: the licence

/** A licence file: a PDF or an image, up to 10 MB. */
export const LICENCE_MAX_BYTES = 10 * 1024 * 1024;
export const LICENCE_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const;
export type LicenceType = (typeof LICENCE_TYPES)[number];
export const LICENCE_EXTENSIONS: Readonly<Record<LicenceType, string>> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};
export const LICENCE_SIGNATURE_BYTES = 8;

/** What a file is by its first bytes, whatever its name or its browser says; null for anything else. */
export function licenceTypeOf(first: Uint8Array): LicenceType | null {
  const starts = (...bytes: number[]) => bytes.every((byte, index) => first[index] === byte);
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return 'application/pdf'; // %PDF-
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  return null;
}

export const VERIFICATION_STATUSES = ['unverified', 'pending', 'verified', 'rejected'] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];
export const VERIFICATION_NAMES: Readonly<Record<VerificationStatus, string>> = {
  unverified: 'Not verified',
  pending: 'Waiting for a check',
  verified: 'Verified',
  rejected: 'Rejected',
};

/**
 * ADM-02: one status for a business from its stations' own. What needs somebody comes first: a licence to check,
 * then one that was rejected. It is verified only when every station is.
 */
export function businessVerification(stations: readonly VerificationStatus[]): VerificationStatus {
  if (stations.includes('pending')) return 'pending';
  if (stations.includes('rejected')) return 'rejected';
  return stations.length > 0 && stations.every((status) => status === 'verified')
    ? 'verified'
    : 'unverified';
}

// ---- ADM-11: overrides

/** ADM-11: the owner is told this long before an override ends. */
export const OVERRIDE_NOTICE_DAYS = 14;

/** When the notice of an override's end is due: 14 days before, or at once for a shorter one. */
export function overrideNoticeAt(override: { createdAt: Date; expiresAt: Date }): Date {
  const before = override.expiresAt.getTime() - OVERRIDE_NOTICE_DAYS * DAY_MS;
  return new Date(Math.max(before, override.createdAt.getTime()));
}

/** "Users: 60 a station", "Stations: unlimited", "Mart till". */
export function overrideText(override: { key: string; value: bigint | null }): string {
  const { key, value } = override;
  if (isFeatureKey(key)) return FEATURE_NAMES[key];
  if (!isLimitKey(key)) return key;
  const amount = value === null ? 'unlimited' : limitText(key, value);
  return `${LIMIT_NAMES[key]}: ${amount}${value !== null && isPerStationLimit(key) ? ' a station' : ''}`;
}

const limitText = (key: string, value: bigint): string =>
  key === 'ai_monthly_cap_kobo'
    ? `₦${(value / 100n).toLocaleString('en-NG')}`
    : key === 'storage_gb'
      ? `${value} GB`
      : value.toLocaleString('en-NG');

// ---- ADM-04: the trial

/** ADM-04: a trial is given more days, never fewer, and at most this many from today. */
export const TRIAL_MAX_DAYS_AHEAD = 365;

export function trialEndRefusal(
  trial: { trialEndsAt: Date | null; paysForPlan: boolean },
  endsAt: Date,
  now: Date,
): string | null {
  if (trial.paysForPlan || !trial.trialEndsAt) return 'This business is not on a trial.';
  if (endsAt <= now || endsAt <= trial.trialEndsAt)
    return 'Choose a day after today and after the trial’s end now.';
  if (daysBetween(now, endsAt) > TRIAL_MAX_DAYS_AHEAD)
    return `A trial can run for at most ${TRIAL_MAX_DAYS_AHEAD} days from today.`;
  return null;
}
