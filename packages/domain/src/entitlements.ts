// Entitlement catalogue and effective entitlements (BIL-08, BIL-12, BR-SUB-04, BR-SUB-11).
// Keys are defined here, in code; plans, add-ons and overrides only assign values to them. A new key
// ships with the code that uses it and a migration that sets it off on existing plan versions.

/**
 * Feature keys, grouped by module. Phase 1 modules are on every plan (PRD "Phase 1 modules"); their
 * keys exist so the guard is in place from day one. Later modules add their keys with their code.
 */
export const FEATURE_KEYS = ['forecourt.shifts', 'mart.pos'] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];

/** Numeric limit keys (BIL-12). A null value means unlimited. */
export const LIMIT_KEYS = [
  'stations',
  'users',
  'devices',
  'ai_monthly_cap_kobo',
  'storage_gb',
  'api_calls_per_day',
] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];

export function isFeatureKey(value: string): value is FeatureKey {
  return (FEATURE_KEYS as readonly string[]).includes(value);
}
export function isLimitKey(value: string): value is LimitKey {
  return (LIMIT_KEYS as readonly string[]).includes(value);
}

/** What one source (a plan version, an add-on or a tenant override) grants. */
export interface EntitlementSource {
  features: Partial<Record<FeatureKey, boolean>>;
  /** null = unlimited; an absent key grants nothing. */
  limits: Partial<Record<LimitKey, bigint | null>>;
}

export interface EffectiveEntitlements {
  features: Record<FeatureKey, boolean>;
  /** null = unlimited; 0n when no source sets the limit. */
  limits: Record<LimitKey, bigint | null>;
}

/**
 * BR-SUB-11: plan version + active add-ons + unexpired overrides. A feature is on if any source
 * turns it on; for each limit the most generous value wins, and unlimited beats any number.
 */
export function effectiveEntitlements(
  sources: readonly EntitlementSource[],
): EffectiveEntitlements {
  const features = Object.fromEntries(FEATURE_KEYS.map((key) => [key, false])) as Record<
    FeatureKey,
    boolean
  >;
  const limits = Object.fromEntries(LIMIT_KEYS.map((key) => [key, 0n])) as Record<
    LimitKey,
    bigint | null
  >;
  for (const source of sources) {
    for (const key of FEATURE_KEYS) {
      if (source.features[key]) features[key] = true;
    }
    for (const key of LIMIT_KEYS) {
      if (!Object.hasOwn(source.limits, key)) continue;
      const value = source.limits[key];
      const current = limits[key];
      if (value === undefined || current === null) continue;
      limits[key] = value === null || value > current ? value : current;
    }
  }
  return { features, limits };
}

/**
 * BR-SUB-04 and BR-SUB-09: may one more be created? Usage above a lowered limit keeps what exists
 * but blocks new ones until usage is back within it.
 */
export function withinLimit(limit: bigint | null, currentUsage: bigint, adding = 1n): boolean {
  return limit === null || currentUsage + adding <= limit;
}

/**
 * BIL-12 limit scope (CTO decision, 17 Dec 2026): plan limits are set per station unless noted.
 * users, devices and the AI monthly cap are per station, so the tenant's allowance is the plan
 * value times its stations; storage_gb and api_calls_per_day are per tenant; stations is a count
 * of itself and is unlimited on every plan.
 */
export const PER_STATION_LIMIT_KEYS = [
  'users',
  'devices',
  'ai_monthly_cap_kobo',
] as const satisfies readonly LimitKey[];

export function isPerStationLimit(key: LimitKey): boolean {
  return (PER_STATION_LIMIT_KEYS as readonly string[]).includes(key);
}

/**
 * The tenant-wide allowance for one limit, given its non-archived station count. Unlimited stays
 * unlimited. A tenant is counted as having at least one station, so the owner can invite staff and
 * register a device while setting up its first station.
 * TODO(PRD-GAP): BIL-12 does not say what a per-station limit is before the first station exists;
 * one station's allowance is assumed.
 */
export function tenantLimit(
  key: LimitKey,
  value: bigint | null,
  stationCount: bigint,
): bigint | null {
  if (value === null || !isPerStationLimit(key)) return value;
  return value * (stationCount > 1n ? stationCount : 1n);
}

/** Every limit scaled to the tenant (see tenantLimit). */
export function tenantLimits(
  limits: Record<LimitKey, bigint | null>,
  stationCount: bigint,
): Record<LimitKey, bigint | null> {
  return Object.fromEntries(
    LIMIT_KEYS.map((key) => [key, tenantLimit(key, limits[key], stationCount)]),
  ) as Record<LimitKey, bigint | null>;
}
