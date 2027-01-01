// Entitlement catalogue and effective entitlements (BIL-08, BIL-12, BR-SUB-04, BR-SUB-11).
// Keys are defined here, in code; plans, add-ons and overrides only assign values to them. A new key
// ships with the code that uses it and a migration that sets it off on existing plan versions.

/**
 * Feature keys, grouped by module. Phase 1 modules are on every plan (PRD "Phase 1 modules"); their
 * keys exist so the guard is in place from day one. Later modules add their keys with their code.
 */
export const FEATURE_KEYS = ['forecourt.shifts', 'mart.pos'] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];
/** BIL-14: what people read for each key. */
export const FEATURE_NAMES: Readonly<Record<FeatureKey, string>> = {
  'forecourt.shifts': 'Fuel shifts',
  'mart.pos': 'Mart till',
};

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
export const LIMIT_NAMES: Readonly<Record<LimitKey, string>> = {
  stations: 'Stations',
  users: 'Users',
  devices: 'Devices',
  ai_monthly_cap_kobo: 'AI use a month',
  storage_gb: 'Storage',
  api_calls_per_day: 'API calls a day',
};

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
  /**
   * The most this source may give, whatever its limits say. BR-SUB-01: a trial takes its features and limits
   * from Growth, whose stations are unlimited, but gives 3. Another source (an override) can still give more.
   */
  caps?: Partial<Record<LimitKey, bigint>>;
}

/** BR-SUB-01: a new business tries Growth for 30 days, with up to 3 stations. */
export const TRIAL_DAYS = 30;
export const TRIAL_PLAN_KEY = 'growth';
export const TRIAL_CAPS = { stations: 3n } as const satisfies EntitlementSource['caps'];

export interface EffectiveEntitlements {
  features: Record<FeatureKey, boolean>;
  /** null = unlimited; 0n when no source sets the limit. */
  limits: Record<LimitKey, bigint | null>;
}

/**
 * BR-SUB-11: plan version + active add-ons + unexpired overrides. A feature is on if any source
 * turns it on; for each limit the most generous value wins, and unlimited beats any number. A source's
 * own caps (a trial, BR-SUB-01) hold that source back before the sources are compared.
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
      const given = source.limits[key];
      const current = limits[key];
      if (given === undefined || current === null) continue;
      const cap = source.caps?.[key];
      const value = cap !== undefined && (given === null || given > cap) ? cap : given;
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

/** BR-SUB-09: a limit the business is above, as one that came down leaves it. */
export interface OverLimit {
  key: LimitKey;
  used: bigint;
  allowed: bigint;
}
export function overLimits(
  limits: Readonly<Record<LimitKey, bigint | null>>,
  usage: Readonly<Partial<Record<LimitKey, bigint>>>,
): OverLimit[] {
  return LIMIT_KEYS.flatMap((key) => {
    const [used, allowed] = [usage[key], limits[key]];
    return used !== undefined && allowed !== null && used > allowed ? [{ key, used, allowed }] : [];
  });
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
 * unlimited. A tenant with no station counts as one station (CTO decision, 18 Dec 2026), so the
 * owner can invite staff and register a device while setting up its first station.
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

/** ADM-12: one value of the platform-wide AI monthly cap, in kobo per station per month. */
export interface PlatformAiCapVersion {
  valueKobo: bigint;
  /** When the value takes effect: for new add-on subscriptions always, for existing ones per BR-SUB-07/08. */
  effectiveAt: Date;
  /** BR-SUB-08: when subscribers were told of a lower value; null if they were not. */
  noticeSentAt: Date | null;
  /** BR-SUB-08: a lower value never reaches existing subscribers. */
  grandfather: boolean;
  /** Orders two versions with the same effectiveAt: the later one wins. */
  createdAt: Date;
}

/** The add-on subscription the platform value is resolved for. */
export interface AddonSubscriptionTerms {
  startedAt: Date;
  /** The start of the current billing period (the last renewal); null before the first renewal. */
  currentPeriodStartedAt: Date | null;
}

/** BR-SUB-08: notice must come at least this long before the renewal that applies a lower value. */
export const VALUE_REMOVAL_NOTICE_DAYS = 30;
const DAY_MS = 86_400_000;

/**
 * ADM-12: the platform-wide AI cap that applies to one add-on subscription whose cap follows the
 * platform, at `now`. Versions are read in the order they took effect:
 * - the value in effect when the add-on started applies from the start (new subscribers get the latest);
 * - a later higher (or equal) value adds value and applies at once (BR-SUB-07);
 * - a later lower value applies only from a renewal on or after both its effective date and 30 days
 *   after notice, never without notice, and never if grandfathered (BR-SUB-08).
 * No version in effect means a cap of 0: an add-on grants no AI spend until the platform admin sets one.
 */
export function platformAiCapFor(
  versions: readonly PlatformAiCapVersion[],
  subscription: AddonSubscriptionTerms,
  now: Date,
): bigint {
  const inEffect = versions
    .filter((version) => version.effectiveAt.getTime() <= now.getTime())
    .sort(
      (a, b) =>
        a.effectiveAt.getTime() - b.effectiveAt.getTime() ||
        a.createdAt.getTime() - b.createdAt.getTime(),
    );
  const started = subscription.startedAt.getTime();
  const renewed = subscription.currentPeriodStartedAt?.getTime() ?? null;
  let cap = 0n;
  for (const version of inEffect) {
    const effective = version.effectiveAt.getTime();
    if (effective <= started || version.valueKobo >= cap) {
      cap = version.valueKobo;
      continue;
    }
    if (version.grandfather || version.noticeSentAt === null || renewed === null) continue;
    const applyFrom = Math.max(
      effective,
      version.noticeSentAt.getTime() + VALUE_REMOVAL_NOTICE_DAYS * DAY_MS,
    );
    if (renewed >= applyFrom) cap = version.valueKobo;
  }
  return cap;
}
