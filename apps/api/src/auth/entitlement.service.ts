import { ForbiddenException, Injectable } from '@nestjs/common';
import {
  and,
  count,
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
  gt,
  type TenantTx,
} from '@dip-ledger/db';
import {
  effectiveEntitlements,
  isFeatureKey,
  isLimitKey,
  tenantLimits,
  withinLimit,
  type EffectiveEntitlements,
  type EntitlementSource,
  type LimitKey,
} from '@dip-ledger/domain';

export interface TenantEntitlements {
  plan: { key: string; name: string; version: number } | null;
  /** BIL-04 status; null when the tenant has no subscription row. */
  status: string | null;
  /**
   * Limits are the tenant-wide allowance: per-station limits (users, devices, AI cap) are already
   * multiplied by the tenant's non-archived stations (BIL-12, CTO decision 17 Dec 2026).
   */
  entitlements: EffectiveEntitlements;
  /** The plan's own values, per station where the limit is per station. */
  planLimits: EffectiveEntitlements['limits'];
  /** Non-archived stations the per-station limits were multiplied by. */
  stationCount: bigint;
}

/**
 * BIL-08 / BIL-12: what the tenant's plan gives it. Read inside the caller's withTenant transaction,
 * so the subscription row is the tenant's own; plan rows are the global catalogue.
 *
 * TODO(P1.8): add active add-ons and unexpired overrides as further sources (BR-SUB-11), and apply
 * the subscription status (read_only blocks writes, BIL-04) once billing defines it.
 */
@Injectable()
export class EntitlementService {
  async load(tx: TenantTx): Promise<TenantEntitlements> {
    const [subscription] = await tx
      .select({
        status: subscriptions.status,
        planVersionId: subscriptions.planVersionId,
        version: planVersions.version,
        key: plans.key,
        name: plans.name,
      })
      .from(subscriptions)
      .innerJoin(planVersions, eq(planVersions.id, subscriptions.planVersionId))
      .innerJoin(plans, eq(plans.id, planVersions.planId));
    if (!subscription) {
      // No subscription: nothing is granted (fail closed).
      const none = effectiveEntitlements([]);
      return {
        plan: null,
        status: null,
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

    const source: EntitlementSource = { features: {}, limits: {} };
    for (const row of features)
      if (isFeatureKey(row.featureKey)) source.features[row.featureKey] = row.enabled;
    for (const row of limits) if (isLimitKey(row.limitKey)) source.limits[row.limitKey] = row.value;

    const effective = effectiveEntitlements([source]);
    const stationCount = await this.usage(tx, 'stations');
    return {
      plan: { key: subscription.key, name: subscription.name, version: subscription.version },
      status: subscription.status,
      entitlements: {
        features: effective.features,
        limits: tenantLimits(effective.limits, stationCount),
      },
      planLimits: effective.limits,
      stationCount,
    };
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

  /**
   * BR-SUB-04: refuses to add one more when the plan's limit is reached. Per-station limits are
   * checked against the tenant-wide allowance (plan value × stations).
   */
  async assertWithinLimit(
    tx: TenantTx,
    key: Extract<LimitKey, 'users' | 'stations' | 'devices'>,
    adding = 1n,
  ): Promise<void> {
    const { entitlements } = await this.load(tx);
    const limit = entitlements.limits[key];
    if (withinLimit(limit, await this.usage(tx, key), adding)) return;
    throw new ForbiddenException({
      code: 'PLAN_LIMIT_REACHED',
      message: `Your plan allows ${String(limit)} ${key} for your stations. Upgrade or remove one first.`,
    });
  }
}
