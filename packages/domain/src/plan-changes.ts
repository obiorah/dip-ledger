// ADM-05, ADM-10, BR-SUB-06 to BR-SUB-10: what a new version of a plan gives and takes, and when it reaches a
// business that is on an older one.
import { DAY_MS, periodEnd, type BillingInterval } from './billing.js';
import {
  FEATURE_KEYS,
  FEATURE_NAMES,
  isPerStationLimit,
  LIMIT_KEYS,
  LIMIT_NAMES,
  VALUE_REMOVAL_NOTICE_DAYS,
  type FeatureKey,
  type LimitKey,
} from './entitlements.js';
import { formatNaira } from './money.js';

/** A plan version's or an add-on version's terms. A key that is left out gives nothing. */
export interface PlanTerms {
  pricePerStationKobo: bigint;
  features: Partial<Record<FeatureKey, boolean>>;
  /** null = unlimited. */
  limits: Partial<Record<LimitKey, bigint | null>>;
}

export interface TermsChange {
  gains: string[];
  losses: string[];
}

/** "15 a station", "unlimited", "₦5,000.00 a station", "none". */
export function limitAmount(key: LimitKey, value: bigint | null): string {
  if (value === null) return 'unlimited';
  if (value === 0n) return 'none';
  const amount =
    key === 'ai_monthly_cap_kobo'
      ? `₦${formatNaira(value)}`
      : key === 'storage_gb'
        ? `${value} GB`
        : value.toLocaleString('en-NG');
  return isPerStationLimit(key) ? `${amount} a station` : amount;
}

/** BR-SUB-07, BR-SUB-08: what a business gains and loses by going from one to the other, in words. */
export function compareTerms(from: PlanTerms, to: PlanTerms): TermsChange {
  const change: TermsChange = { gains: [], losses: [] };
  if (to.pricePerStationKobo !== from.pricePerStationKobo)
    (to.pricePerStationKobo < from.pricePerStationKobo ? change.gains : change.losses).push(
      `Price: ₦${formatNaira(from.pricePerStationKobo)} to ₦${formatNaira(to.pricePerStationKobo)} a station a month`,
    );
  for (const key of FEATURE_KEYS) {
    const [had, has] = [!!from.features[key], !!to.features[key]];
    if (had !== has) (has ? change.gains : change.losses).push(FEATURE_NAMES[key]);
  }
  for (const key of LIMIT_KEYS) {
    const [before, after] = [from.limits[key], to.limits[key]].map((value) =>
      value === undefined ? 0n : value,
    ) as [bigint | null, bigint | null];
    if (before === after) continue;
    const more = after === null || (before !== null && after > before);
    (more ? change.gains : change.losses).push(
      `${LIMIT_NAMES[key]}: ${limitAmount(key, before)} to ${limitAmount(key, after)}`,
    );
  }
  return change;
}

/**
 * ADM-05, ADM-10. `renewal`: what takes value away applies at the first renewal 30 days after notice (the default).
 * `grandfather`: it never does. `move`: everybody on one version goes to another plan or version, always with notice.
 */
export const ROLLOUT_MODES = ['renewal', 'grandfather', 'move'] as const;
export type RolloutMode = (typeof ROLLOUT_MODES)[number];

export type RolloutOutcome = 'now' | 'renewal' | 'stays';

/**
 * What a rollout does to one business. Without a paid plan there is no renewal to wait for: it gets what only adds,
 * and otherwise takes the latest version when it chooses a plan (BR-SUB-06).
 */
export function rolloutOutcome(
  mode: RolloutMode,
  change: TermsChange,
  paysForPlan: boolean,
): RolloutOutcome {
  if (mode === 'move') return paysForPlan ? 'renewal' : 'stays';
  if (change.losses.length === 0) return 'now';
  return mode === 'renewal' && paysForPlan ? 'renewal' : 'stays';
}

/** BR-SUB-08: the earliest renewal that may apply a change the owner was told of at `noticeAt`. */
export const appliesFrom = (noticeAt: Date): Date =>
  new Date(noticeAt.getTime() + VALUE_REMOVAL_NOTICE_DAYS * DAY_MS);

/** BR-SUB-08, ADM-10: the renewal that will apply it, if the business goes on renewing as it does now. */
export function renewalFor(
  period: { endsAt: Date; interval: BillingInterval; anchorDay: number },
  from: Date,
): Date {
  let at = period.endsAt;
  while (at < from) at = periodEnd(at, period.interval, period.anchorDay);
  return at;
}

export interface PlanVersionRef {
  id: string;
  planId: string;
  version: number;
  terms: PlanTerms;
}
export interface RolloutRef {
  mode: RolloutMode;
  /** ADM-10: the one version that is moved; null for a new version of a plan. */
  fromVersionId: string | null;
  to: PlanVersionRef;
}
export interface SubscriberRef {
  current: PlanVersionRef;
  /** BR-SUB-05: what the owner chose for the next renewal. */
  next: PlanVersionRef | null;
  /** A change the owner was told of and that has not applied yet. */
  pending: { to: PlanVersionRef } | null;
  paysForPlan: boolean;
}
export interface RolloutDecision {
  outcome: RolloutOutcome;
  /** From what the business would be on to the new version. */
  change: TermsChange;
  from: PlanVersionRef;
  /** The version it is on, or chose, is replaced right now. */
  setCurrent: boolean;
  setNext: boolean;
  /** The change it was waiting for no longer comes. */
  dropPending: boolean;
  /** It is no worse than what the owner was told already, so that notice still counts. */
  sameNotice: boolean;
}

/**
 * What one rollout means for one business; null when it is not about that business. The console's preview and the
 * worker both ask this, so what the admin saw is what happens.
 *
 * TODO(PRD-GAP): BR-SUB-07 gives what only adds to "every subscriber of the plan", and BR-SUB-08 lets some keep an
 * older version. Default: each business's own version is compared with the new one, so one that was grandfathered at
 * a lower price keeps that price and does not get what was added since.
 */
export function rolloutFor(rollout: RolloutRef, business: SubscriberRef): RolloutDecision | null {
  const { mode, to } = rollout;
  const { current, next, pending, paysForPlan } = business;
  const concerns = (version: PlanVersionRef | null): version is PlanVersionRef =>
    !!version &&
    (rollout.fromVersionId
      ? version.id === rollout.fromVersionId
      : version.planId === to.planId && version.version < to.version);
  const outcomeOf = (version: PlanVersionRef | null) =>
    concerns(version)
      ? rolloutOutcome(mode, compareTerms(version.terms, to.terms), paysForPlan)
      : null;
  const heading = next ?? current;
  const told = pending && concerns(pending.to) ? pending.to : null;
  if (!concerns(current) && !concerns(heading) && !told) return null;

  const decision: RolloutDecision = {
    outcome: 'stays',
    change: compareTerms(heading.terms, to.terms),
    from: heading,
    setCurrent: outcomeOf(current) === 'now',
    setNext: outcomeOf(next) === 'now',
    dropPending: false,
    sameNotice: false,
  };
  const outcome = outcomeOf(heading);
  if (outcome === 'now') return { ...decision, outcome, dropPending: !!told };
  if (told) {
    // It was to get an older version than this one.
    const better = mode !== 'move' && compareTerms(told.terms, to.terms).losses.length === 0;
    if (better || mode !== 'grandfather')
      return { ...decision, outcome: 'renewal', dropPending: true, sameNotice: better };
  } else if (outcome === 'renewal' && (!pending || mode === 'move'))
    return { ...decision, outcome, dropPending: !!pending };
  return decision.setCurrent ? { ...decision, outcome: 'now' } : decision;
}

// ---- BIL-13: add-ons, versioned like plans (BR-SUB-06 to BR-SUB-08)

export interface AddonVersionRef {
  id: string;
  version: number;
  mode: Exclude<RolloutMode, 'move'>;
  /** What it costs and gives on the plan the business is on; null = it cannot be had on that plan. */
  terms: PlanTerms | null;
}

const NO_ADDON: PlanTerms = { pricePerStationKobo: 0n, features: {}, limits: {} };

/** What a newer version of an add-on means for a business that pays for an older one. */
export function addonStep(
  held: AddonVersionRef,
  newer: AddonVersionRef,
): { outcome: RolloutOutcome; change: TermsChange } {
  const change = compareTerms(held.terms ?? NO_ADDON, newer.terms ?? NO_ADDON);
  // It costs nothing either once it is gone, which is no gain to name.
  if (!newer.terms) change.gains = change.gains.filter((each) => !each.startsWith('Price: '));
  const taken = newer.terms ? change : { ...change, losses: ['The add-on', ...change.losses] };
  return { outcome: rolloutOutcome(newer.mode, taken, true), change: taken };
}

/**
 * BR-SUB-07, BR-SUB-08: the version a period that starts at `startsAt` is on. `toldAt` says when the owner was told
 * of a version that takes value away; without it, that version does not apply.
 */
export function addonVersionAt<T extends AddonVersionRef>(
  held: T,
  versions: readonly T[],
  startsAt: Date,
  toldAt: (versionId: string) => Date | null,
): T {
  let current = held;
  for (const newer of versions
    .filter((each) => each.version > held.version)
    .sort((a, b) => a.version - b.version)) {
    const { outcome } = addonStep(current, newer);
    const told = toldAt(newer.id);
    if (outcome === 'now' || (outcome === 'renewal' && told && appliesFrom(told) <= startsAt))
      current = newer;
  }
  return current;
}

/** What an add-on gives on one plan, in words. */
export function termsGive({ features, limits }: Pick<PlanTerms, 'features' | 'limits'>): string[] {
  return [
    ...FEATURE_KEYS.filter((key) => features[key]).map((key) => FEATURE_NAMES[key]),
    ...LIMIT_KEYS.flatMap((key) => {
      const value = limits[key];
      return value === undefined || value === 0n
        ? []
        : [`${LIMIT_NAMES[key]}: ${limitAmount(key, value)}`];
    }),
  ];
}
