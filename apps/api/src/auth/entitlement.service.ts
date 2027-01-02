import { ForbiddenException, Injectable } from '@nestjs/common';
import {
  addonVersionFeatures,
  addonVersionLimits,
  and,
  count,
  inArray,
  deliveries,
  documents,
  or,
  purchaseOrders,
  shifts,
  stockLedger,
  tillSessions,
  subscriptionAddons,
  desc,
  devices,
  eq,
  isNull,
  memberships,
  invitations,
  planVersionFeatures,
  planVersionLimits,
  planVersions,
  plans,
  stations,
  subscriptions,
  tenantOverrides,
  gt,
  sql,
  type TenantTx,
} from '@dip-ledger/db';
import {
  effectiveEntitlements,
  FEATURE_KEYS,
  FEATURE_NAMES,
  overLimits,
  isFeatureKey,
  isLimitKey,
  platformAiCapFor,
  subscriptionState,
  TRIAL_CAPS,
  TRIAL_PLAN_KEY,
  tenantLimits,
  withinLimit,
  type EffectiveEntitlements,
  type EntitlementSource,
  type FeatureKey,
  type LimitKey,
  type OverLimit,
} from '@dip-ledger/domain';

import { addonInUse, aiCapVersions } from '../billing/addons.service.js';
import { isSample } from '../onboarding/sample/is-sample.js';

/** BR-SUB-09: where a feature leaves its records. A new feature has to say. */
const RECORDS_OF = {
  'forecourt.shifts': [shifts, deliveries],
  'mart.pos': [tillSessions, stockLedger, purchaseOrders],
} as const satisfies Record<FeatureKey, readonly object[]>;

/** BIL-08: what every refusal for a missing feature says, in the names people read. */
export const notInPlan = (features: readonly FeatureKey[]) =>
  new ForbiddenException({
    code: 'FEATURE_NOT_IN_PLAN',
    message: `Your plan does not include ${features.map((key) => FEATURE_NAMES[key]).join(' or ')}.`,
  });

/** ADM-11: not ended and not expired. */
export const overrideInForce = (now: Date) =>
  and(
    isNull(tenantOverrides.endedAt),
    or(isNull(tenantOverrides.expiresAt), gt(tenantOverrides.expiresAt, now)),
  );

export interface TenantEntitlements {
  plan: { key: string; name: string; version: number } | null;
  /** BIL-04 status now (subscriptionState); null when the tenant has no subscription row. */
  status: string | null;
  /** BR-SUB-03: nothing new can be started. ReadOnlyGuard and SyncUploadService enforce it. */
  readOnly: boolean;
  /** ADM-04: read-only because the platform suspended it, whatever it has paid. */
  suspended: boolean;
  /** When it becomes read-only if nothing is paid. */
  readOnlyAt: Date | null;
  /**
   * Limits are the tenant-wide allowance: per-station limits (users, devices, AI cap) are already
   * multiplied by the tenant's non-archived stations (BIL-12, CTO decision 17 Dec 2026).
   */
  entitlements: EffectiveEntitlements;
  /** Plan and add-on values before scaling, per station where the limit is per station. */
  planLimits: EffectiveEntitlements['limits'];
  /** Non-archived stations the per-station limits were multiplied by. */
  stationCount: bigint;
}

/**
 * BIL-08 / BIL-12 / BR-SUB-11: what the tenant's plan and active add-ons give it. Read inside the
 * caller's withTenant transaction, so subscription rows are the tenant's own; plan and add-on rows
 * are the global catalogue.
 * A tenant's unexpired overrides (ADM-11) are a source each.
 */
@Injectable()
export class EntitlementService {
  async load(tx: TenantTx): Promise<TenantEntitlements> {
    const [subscription] = await tx
      .select({
        status: subscriptions.status,
        trialEndsAt: subscriptions.trialEndsAt,
        currentPeriodEndsAt: subscriptions.currentPeriodEndsAt,
        billingInterval: subscriptions.billingInterval,
        suspendedAt: subscriptions.suspendedAt,
        planVersionId: subscriptions.planVersionId,
        planId: planVersions.planId,
        version: planVersions.version,
        key: plans.key,
        name: plans.name,
      })
      .from(subscriptions)
      .innerJoin(planVersions, eq(planVersions.id, subscriptions.planVersionId))
      .innerJoin(plans, eq(plans.id, planVersions.planId));
    if (!subscription && (await isSample(tx))) return this.sample(tx);
    if (!subscription) {
      // No subscription: nothing is granted (fail closed).
      const none = effectiveEntitlements([]);
      return {
        plan: null,
        status: null,
        readOnly: false,
        suspended: false,
        readOnlyAt: null,
        entitlements: none,
        planLimits: none.limits,
        stationCount: await this.usage(tx, 'stations'),
      };
    }

    const features = await tx
      .select()
      .from(planVersionFeatures)
      .where(eq(planVersionFeatures.planVersionId, subscription.planVersionId));
    const limits = await tx
      .select()
      .from(planVersionLimits)
      .where(eq(planVersionLimits.planVersionId, subscription.planVersionId));

    const source: EntitlementSource = {
      features: {},
      limits: {},
      // BR-SUB-01: a trial gives up to 3 stations, though Growth's are unlimited.
      // It stays so once the trial has ended, until a plan is paid for.
      ...(subscription.status === 'trialing' ||
      (subscription.trialEndsAt && !subscription.billingInterval)
        ? { caps: TRIAL_CAPS }
        : {}),
    };
    for (const row of features)
      if (isFeatureKey(row.featureKey)) source.features[row.featureKey] = row.enabled;
    for (const row of limits) if (isLimitKey(row.limitKey)) source.limits[row.limitKey] = row.value;

    const effective = effectiveEntitlements([
      source,
      ...(await this.addonSources(tx, subscription.planId)),
      ...(await this.overrideSources(tx)),
    ]);
    const stationCount = await this.usage(tx, 'stations');
    const state = subscriptionState(subscription, new Date());
    return {
      plan: { key: subscription.key, name: subscription.name, version: subscription.version },
      status: state.status,
      readOnly: state.readOnly,
      suspended: state.suspended,
      readOnlyAt: state.readOnlyAt,
      entitlements: {
        features: effective.features,
        limits: tenantLimits(effective.limits, stationCount),
      },
      planLimits: effective.limits,
      stationCount,
    };
  }

  /** ONB-05 (ADR 0034): sample data opens everything in the newest Growth, for one station and without phones or a bill. */
  private async sample(tx: TenantTx): Promise<TenantEntitlements> {
    const [growth] = await tx
      .select({
        id: planVersions.id,
        key: plans.key,
        name: plans.name,
        version: planVersions.version,
      })
      .from(planVersions)
      .innerJoin(plans, eq(plans.id, planVersions.planId))
      .where(eq(plans.key, TRIAL_PLAN_KEY))
      .orderBy(desc(planVersions.version))
      .limit(1);
    if (!growth) throw new Error('The plan of the sample is missing');
    const rows = await tx
      .select()
      .from(planVersionFeatures)
      .where(eq(planVersionFeatures.planVersionId, growth.id));
    const source: EntitlementSource = {
      features: {},
      limits: { stations: 1n, users: await this.usage(tx, 'users'), devices: 0n },
    };
    for (const row of rows)
      if (isFeatureKey(row.featureKey)) source.features[row.featureKey] = row.enabled;
    const entitlements = effectiveEntitlements([source]);
    return {
      plan: { key: growth.key, name: growth.name, version: growth.version },
      status: null,
      readOnly: false,
      suspended: false,
      readOnlyAt: null,
      entitlements,
      planLimits: entitlements.limits,
      stationCount: 1n,
    };
  }

  /**
   * BIL-13 / BR-SUB-11: one source per add-on the tenant has, with what it lists for the tenant's plan. A cancelled add-on keeps giving until
   * its period ends (BR-SUB-05). ADM-12: an AI cap that follows the platform takes the platform-wide
   * value that applies to this subscription (platformAiCapFor, BR-SUB-07/08).
   */
  private async addonSources(tx: TenantTx, planId: string): Promise<EntitlementSource[]> {
    const now = new Date();
    const owned = await tx
      .select({
        addonVersionId: subscriptionAddons.addonVersionId,
        startedAt: subscriptionAddons.startedAt,
        currentPeriodStartedAt: subscriptionAddons.currentPeriodStartedAt,
      })
      .from(subscriptionAddons)
      .where(addonInUse(now));
    if (owned.length === 0) return [];
    const versionIds = [...new Set(owned.map((row) => row.addonVersionId))];
    const features = await tx
      .select()
      .from(addonVersionFeatures)
      .where(
        and(
          inArray(addonVersionFeatures.addonVersionId, versionIds),
          eq(addonVersionFeatures.planId, planId),
        ),
      );
    const limits = await tx
      .select()
      .from(addonVersionLimits)
      .where(
        and(
          inArray(addonVersionLimits.addonVersionId, versionIds),
          eq(addonVersionLimits.planId, planId),
        ),
      );
    const platformCaps = limits.some((row) => row.followsPlatform) ? await aiCapVersions(tx) : [];

    return owned.map((addon) => {
      const source: EntitlementSource = { features: {}, limits: {} };
      for (const row of features)
        if (row.addonVersionId === addon.addonVersionId && isFeatureKey(row.featureKey))
          source.features[row.featureKey] = row.enabled;
      for (const row of limits) {
        if (row.addonVersionId !== addon.addonVersionId || !isLimitKey(row.limitKey)) continue;
        source.limits[row.limitKey] = row.followsPlatform
          ? platformAiCapFor(platformCaps, addon, now)
          : row.value;
      }
      return source;
    });
  }

  /** ADM-11, BR-SUB-11: one source per override in force. */
  private async overrideSources(tx: TenantTx): Promise<EntitlementSource[]> {
    const rows = await tx.select().from(tenantOverrides).where(overrideInForce(new Date()));
    return rows.map(({ kind, key, value }) => ({
      features: kind === 'feature' && isFeatureKey(key) ? { [key]: true } : {},
      limits: kind === 'limit' && isLimitKey(key) ? { [key]: value } : {},
    }));
  }

  /** Current usage of a counted limit in the tenant. */
  async usage(
    tx: TenantTx,
    key: Extract<LimitKey, 'users' | 'stations' | 'devices'>,
  ): Promise<bigint> {
    if (key === 'users') {
      // Active people plus pending, unexpired invitations: each will become a user on acceptance.
      const [members] = await tx
        .select({ n: count() })
        .from(memberships)
        .where(isNull(memberships.deactivatedAt));
      const [pending] = await tx
        .select({ n: count() })
        .from(invitations)
        .where(and(eq(invitations.status, 'pending'), gt(invitations.expiresAt, new Date())));
      return BigInt((members?.n ?? 0) + (pending?.n ?? 0));
    }
    if (key === 'stations') {
      const [row] = await tx
        .select({ n: count() })
        .from(stations)
        .where(isNull(stations.archivedAt));
      return BigInt(row?.n ?? 0);
    }
    const [row] = await tx.select({ n: count() }).from(devices).where(isNull(devices.revokedAt));
    return BigInt(row?.n ?? 0);
  }

  /** BR-SUB-09: whether the business ever recorded anything with a feature, so that there is a history to see. */
  async hasRecords(tx: TenantTx, feature: FeatureKey): Promise<boolean> {
    for (const table of RECORDS_OF[feature]) {
      const [row] = await tx.select({ id: table.id }).from(table).limit(1);
      if (row) return true;
    }
    return false;
  }

  /** BR-SUB-09: whether any of these features is in the plan, or was and left a history to see and export. */
  async readable(
    tx: TenantTx,
    { features }: EffectiveEntitlements,
    needs: readonly FeatureKey[],
  ): Promise<boolean> {
    if (needs.some((key) => features[key])) return true;
    for (const key of needs) if (await this.hasRecords(tx, key)) return true;
    return false;
  }

  /** BIL-14, BR-SUB-04: the bytes of every photo kept: what counts against the plan's storage. */
  async storageBytes(tx: TenantTx): Promise<bigint> {
    const [used] = await tx
      .select({ bytes: sql<string>`coalesce(sum(${documents.sizeBytes}), 0)` })
      .from(documents);
    return BigInt(used?.bytes ?? '0');
  }

  /** BR-SUB-09: what came down below what the business has: limits it is over, and features it can only look back at. */
  async reduced(
    tx: TenantTx,
    { features, limits }: EffectiveEntitlements,
  ): Promise<{ over: OverLimit[]; viewOnly: FeatureKey[] }> {
    const usage: Partial<Record<LimitKey, bigint>> = {};
    for (const key of ['stations', 'users', 'devices'] as const)
      usage[key] = await this.usage(tx, key);
    const viewOnly: FeatureKey[] = [];
    for (const key of FEATURE_KEYS)
      if (!features[key] && (await this.hasRecords(tx, key))) viewOnly.push(key);
    return { over: overLimits(limits, usage), viewOnly };
  }

  /**
   * BR-SUB-04: refuses to add one more when the plan's limit is reached. Per-station limits are
   * checked against the tenant-wide allowance (plan value × stations).
   */
  async assertWithinLimit(
    tx: TenantTx,
    key: Extract<LimitKey, 'users' | 'stations' | 'devices'>,
    adding = 1n,
  ): Promise<void> {
    const { entitlements, status } = await this.load(tx);
    const limit = entitlements.limits[key];
    if (withinLimit(limit, await this.usage(tx, key), adding)) return;
    throw new ForbiddenException({
      code: 'PLAN_LIMIT_REACHED',
      message:
        key === 'stations'
          ? `Your ${status === 'trialing' ? 'trial' : 'plan'} allows up to ${String(limit)} stations. ${status === 'trialing' ? 'Choose a plan to add more.' : 'Upgrade or archive one first.'}`
          : `Your plan allows ${String(limit)} ${key} for your stations. Upgrade or remove one first.`,
    });
  }
}
