import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  addonChangeNotices,
  addons,
  addonVersionFeatures,
  addonVersionLimits,
  addonVersionPlans,
  addonVersions,
  and,
  asc,
  billingNotices,
  eq,
  gt,
  isNotNull,
  isNull,
  or,
  platformAiCapVersions,
  subscriptionAddons,
  subscriptions,
  type BillTerms,
  type ConsoleTx,
  type TenantTx,
} from '@dip-ledger/db';
import {
  addonStep,
  addonVersionAt,
  appliesFrom,
  isFeatureKey,
  isLimitKey,
  limitAmount,
  LIMIT_NAMES,
  platformAiCapFor,
  termsGive,
  type AddonVersionRef,
  type PlanTerms,
  type PlatformAiCapVersion,
  type RolloutOutcome,
  type TermsChange,
} from '@dip-ledger/domain';
import type { BillingOverview } from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { changeEmail, noticeDay, renewalToTell } from './plan-changes.service.js';

export interface AddonVersionNamed {
  id: string;
  addonId: string;
  name: string;
  status: string;
  displayOrder: number;
  version: number;
  mode: 'renewal' | 'grandfather';
  priceKobo: bigint;
  createdAt: Date;
  /** BIL-13: what it gives on each plan it goes on. */
  plans: Map<string, { terms: PlanTerms; followsPlatform: boolean }>;
}
type Held = typeof subscriptionAddons.$inferSelect;
type Subscription = typeof subscriptions.$inferSelect;

/** An add-on as a bill charges for it. */
export interface AddonTerms {
  addonId: string;
  versionId: string;
  name: string;
  priceKobo: bigint;
  limits: PlanTerms['limits'];
}

/** Every add-on version. A cap that follows the platform stands here with the platform's latest value (ADM-12). */
export async function addonVersionsById(
  tx: TenantTx | ConsoleTx,
): Promise<Map<string, AddonVersionNamed>> {
  const caps = await tx
    .select({ value: platformAiCapVersions.valueKobo })
    .from(platformAiCapVersions)
    .orderBy(asc(platformAiCapVersions.effectiveAt), asc(platformAiCapVersions.createdAt));
  const platformCap = caps.at(-1)?.value ?? 0n;
  const rows = await tx
    .select({
      id: addonVersions.id,
      addonId: addonVersions.addonId,
      name: addons.name,
      status: addons.status,
      displayOrder: addons.displayOrder,
      version: addonVersions.version,
      mode: addonVersions.mode,
      priceKobo: addonVersions.pricePerStationKobo,
      createdAt: addonVersions.createdAt,
    })
    .from(addonVersions)
    .innerJoin(addons, eq(addons.id, addonVersions.addonId));
  const byId = new Map<string, AddonVersionNamed>(
    rows.map((row) => [row.id, { ...row, plans: new Map() }]),
  );
  for (const row of await tx.select().from(addonVersionPlans)) {
    const version = byId.get(row.addonVersionId)!;
    version.plans.set(row.planId, {
      terms: { pricePerStationKobo: version.priceKobo, features: {}, limits: {} },
      followsPlatform: false,
    });
  }
  for (const row of await tx.select().from(addonVersionFeatures))
    if (isFeatureKey(row.featureKey))
      byId.get(row.addonVersionId)!.plans.get(row.planId)!.terms.features[row.featureKey] =
        row.enabled;
  for (const row of await tx.select().from(addonVersionLimits)) {
    if (!isLimitKey(row.limitKey)) continue;
    const on = byId.get(row.addonVersionId)!.plans.get(row.planId)!;
    on.terms.limits[row.limitKey] = row.followsPlatform ? platformCap : row.value;
    if (row.followsPlatform) on.followsPlatform = true;
  }
  return byId;
}

export const onPlan = (version: AddonVersionNamed, planId: string): AddonVersionRef => ({
  id: version.id,
  version: version.version,
  mode: version.mode,
  terms: version.plans.get(planId)?.terms ?? null,
});

const latestFirst = (versions: Map<string, AddonVersionNamed>, addonId: string) =>
  [...versions.values()]
    .filter((each) => each.addonId === addonId)
    .sort((a, b) => b.version - a.version);

/** ADM-12: the platform-wide AI caps, each with the day this business was told of it. */
export async function aiCapVersions(
  tx: TenantTx,
): Promise<(PlatformAiCapVersion & { id: string; byAdmin: boolean })[]> {
  const told = new Map(
    (
      await tx
        .select({ id: addonChangeNotices.aiCapVersionId, at: addonChangeNotices.noticedAt })
        .from(addonChangeNotices)
        .where(isNotNull(addonChangeNotices.aiCapVersionId))
    ).map((row) => [row.id, row.at]),
  );
  return (
    await tx.select().from(platformAiCapVersions).orderBy(asc(platformAiCapVersions.createdAt))
  ).map(({ createdBy, ...row }) => ({
    ...row,
    byAdmin: !!createdBy,
    noticeSentAt: told.get(row.id) ?? row.noticeSentAt,
  }));
}

/** BR-SUB-05: in use now: also one the owner stopped, until the renewal it was stopped for. */
export const addonInUse = (now: Date) =>
  or(
    and(eq(subscriptionAddons.status, 'active'), isNull(subscriptionAddons.endsAt)),
    gt(subscriptionAddons.endsAt, now),
  );
const goesOn = (row: Held) => row.status === 'active' && !row.endsAt;

/**
 * BIL-13, ADM-05, ADM-12 (ADR 0033): what a business has on top of its plan, which version of it, and what it is
 * told when that changes. BillingService makes the bills and calls this inside its own transaction.
 */
@Injectable()
export class AddonsService {
  constructor(
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  private inUse(tx: TenantTx, now: Date): Promise<Held[]> {
    return tx
      .select()
      .from(subscriptionAddons)
      .where(addonInUse(now))
      .orderBy(asc(subscriptionAddons.createdAt), asc(subscriptionAddons.id));
  }

  /** What is paid for in the running period, as far as it goes on this plan. */
  async running(tx: TenantTx, planId: string, now: Date): Promise<AddonTerms[]> {
    const versions = await addonVersionsById(tx);
    return (await this.inUse(tx, now)).flatMap((row) =>
      termsOn(versions.get(row.addonVersionId)!, planId),
    );
  }

  /** BR-SUB-08: what the period that starts at `startsAt` pays for, each in the version that then counts. */
  async atRenewal(tx: TenantTx, planId: string, startsAt: Date): Promise<AddonTerms[]> {
    const versions = await addonVersionsById(tx);
    const told = await this.told(tx);
    return (await tx.select().from(subscriptionAddons).orderBy(asc(subscriptionAddons.createdAt)))
      .filter(goesOn)
      .flatMap((row) => {
        const held = versions.get(row.addonVersionId)!;
        const then = addonVersionAt(
          onPlan(held, planId),
          latestFirst(versions, held.addonId).map((each) => onPlan(each, planId)),
          startsAt,
          (id) => told.get(id) ?? null,
        );
        return termsOn(versions.get(then.id)!, planId);
      });
  }

  /** BR-SUB-06: after a break everything is chosen anew, so what the business had comes back as it is sold now. */
  async afterBreak(tx: TenantTx, planId: string): Promise<AddonTerms[]> {
    const versions = await addonVersionsById(tx);
    return (await tx.select().from(subscriptionAddons).orderBy(asc(subscriptionAddons.createdAt)))
      .filter(goesOn)
      .flatMap((row) => {
        const latest = latestFirst(versions, versions.get(row.addonVersionId)!.addonId)[0]!;
        return latest.status === 'active' ? termsOn(latest, planId) : [];
      });
  }

  /** What can be added: the latest version of an add-on that is offered and goes on the business's plan. */
  async wanted(tx: TenantTx, planId: string, addonId: string, now: Date): Promise<AddonTerms> {
    const versions = await addonVersionsById(tx);
    const latest = latestFirst(versions, addonId)[0];
    const [terms] = latest?.status === 'active' ? termsOn(latest, planId) : [];
    if (!terms) throw notOffered();
    for (const row of await this.inUse(tx, now))
      if (versions.get(row.addonVersionId)!.addonId === addonId)
        throw new ConflictException({
          code: 'ADDON_IN_USE',
          message: `Your business already has ${terms.name}.`,
        });
    return terms;
  }

  /** BR-SUB-05: stopped at the next renewal, or taken back before it. */
  async setCancelled(
    tx: TenantTx,
    caller: { tenantId: string; userId: string },
    subscription: Subscription,
    { addonId, cancelled }: { addonId: string; cancelled: boolean },
    now: Date,
  ): Promise<void> {
    const versions = await addonVersionsById(tx);
    const row = (await this.inUse(tx, now)).find(
      (each) => versions.get(each.addonVersionId)!.addonId === addonId,
    );
    if (!row) throw notOffered();
    if (goesOn(row) !== cancelled) return;
    await tx
      .update(subscriptionAddons)
      .set(
        cancelled
          ? { status: 'cancelled', endsAt: subscription.currentPeriodEndsAt ?? now }
          : { status: 'active', endsAt: null },
      )
      .where(eq(subscriptionAddons.id, row.id));
    await this.audit.record(
      tx,
      { ...caller, deviceId: null },
      {
        action: cancelled ? 'subscription.addon_cancel' : 'subscription.addon_resume',
        entityType: 'subscription_addon',
        entityId: row.id,
        after: { addon: versions.get(row.addonVersionId)!.name },
      },
    );
  }

  /** A bill is paid: the business has the add-ons it names. A whole period names all of them, and so does an upgrade. */
  async paid(
    tx: TenantTx,
    tenantId: string,
    subscriptionId: string,
    kind: 'period' | 'upgrade' | 'addon',
    terms: BillTerms,
    now: Date,
  ): Promise<void> {
    const versions = await addonVersionsById(tx);
    const bought = new Map((terms.addons ?? []).map((each) => [each.addonId, each.versionId]));
    const startedAt =
      kind === 'period' ? { currentPeriodStartedAt: new Date(terms.periodStartsAt) } : {};
    for (const row of await this.inUse(tx, now)) {
      const { addonId } = versions.get(row.addonVersionId)!;
      const versionId = bought.get(addonId);
      bought.delete(addonId);
      if (versionId)
        await tx
          .update(subscriptionAddons)
          .set({ addonVersionId: versionId, ...startedAt })
          .where(eq(subscriptionAddons.id, row.id));
      else if (kind !== 'addon')
        await tx
          .update(subscriptionAddons)
          .set({ status: 'cancelled', endsAt: now })
          .where(eq(subscriptionAddons.id, row.id));
    }
    for (const versionId of bought.values())
      await tx.insert(subscriptionAddons).values({
        tenantId,
        subscriptionId,
        addonVersionId: versionId,
        status: 'active',
        startedAt: now,
        ...startedAt,
      });
  }

  private async told(tx: TenantTx): Promise<Map<string, Date>> {
    const rows = await tx
      .select({ id: addonChangeNotices.addonVersionId, at: addonChangeNotices.noticedAt })
      .from(addonChangeNotices)
      .where(eq(addonChangeNotices.outcome, 'renewal'));
    return new Map(rows.flatMap((row) => (row.id ? [[row.id, row.at] as const] : [])));
  }

  /**
   * ADM-05, ADM-12: every new version of an add-on the business has, and every new platform-wide AI cap, once. True
   * when a version changed right now, and with it perhaps the price of a bill that is open.
   */
  async takeUp(tx: TenantTx, tenantId: string, planId: string, now: Date): Promise<boolean> {
    const held = (await this.inUse(tx, now)).filter(goesOn);
    if (held.length === 0) return false;
    const [subscription] = await tx.select().from(subscriptions);
    const versions = await addonVersionsById(tx);
    const had = new Set(
      (await tx.select().from(addonChangeNotices)).map(
        (row) => row.addonVersionId ?? row.aiCapVersionId,
      ),
    );
    let changed = false;
    for (const row of held) {
      let on = versions.get(row.addonVersionId)!;
      for (const newer of latestFirst(versions, on.addonId).reverse()) {
        if (newer.version <= on.version || had.has(newer.id)) continue;
        const { outcome, change } = addonStep(onPlan(on, planId), onPlan(newer, planId));
        if (outcome === 'now') {
          await tx
            .update(subscriptionAddons)
            .set({ addonVersionId: newer.id })
            .where(eq(subscriptionAddons.id, row.id));
          on = newer;
          changed = true;
        }
        await this.tell(tx, tenantId, subscription!, {
          key: { addonVersionId: newer.id },
          name: newer.name,
          outcome,
          change,
          now,
        });
      }
    }

    const caps = await aiCapVersions(tx);
    for (const [index, cap] of caps.entries()) {
      if (!cap.byAdmin || had.has(cap.id)) continue;
      const row = held.find(
        (each) =>
          versions.get(each.addonVersionId)!.plans.get(planId)?.followsPlatform &&
          each.startedAt < cap.effectiveAt,
      );
      if (!row) continue;
      const before = platformAiCapFor(caps.slice(0, index), row, now);
      if (before === cap.valueKobo) continue;
      await this.tell(tx, tenantId, subscription!, {
        key: { aiCapVersionId: cap.id },
        name: versions.get(row.addonVersionId)!.name,
        ...capChange(before, cap),
        now,
      });
    }
    return changed;
  }

  private async tell(
    tx: TenantTx,
    tenantId: string,
    subscription: Subscription,
    step: {
      key: { addonVersionId: string } | { aiCapVersionId: string };
      name: string;
      outcome: RolloutOutcome;
      change: TermsChange;
      now: Date;
    },
  ): Promise<void> {
    const { key, name, outcome, change, now } = step;
    await tx.insert(addonChangeNotices).values({ tenantId, ...key, outcome, noticedAt: now });
    await this.audit.record(
      tx,
      { tenantId, userId: null, deviceId: null },
      {
        action: {
          now: 'subscription.addon_improved',
          renewal: 'subscription.addon_change_notice',
          stays: 'subscription.addon_kept',
        }[outcome],
        entityType: 'subscription',
        entityId: subscription.id,
        after: { addon: name, ...change },
      },
    );
    if (outcome === 'stays') return;
    const id = 'addonVersionId' in key ? key.addonVersionId : key.aiCapVersionId;
    const onDay =
      outcome === 'renewal'
        ? noticeDay.format(renewalToTell(subscription, appliesFrom(now)))
        : null;
    await this.notifications.raise(tx, {
      tenantId,
      stationId: null,
      type: 'plan_changed',
      entityType: 'subscription',
      entityId: subscription.id,
      dedupeKey: `addon:${id}`,
      params: { addon: name, ...(onDay ? { onDay } : {}) },
      to: await this.notifications.owners(tx),
    });
    if (onDay)
      await tx.insert(billingNotices).values({
        tenantId,
        kind: 'plan_change',
        noticeKey: `addon:${id}`,
        message: {
          subject: `Your Dip Ledger ${name} add-on changes on ${onDay}`,
          text: changeEmail(
            `Your ${name} add-on on Dip Ledger changes on ${onDay}, when your plan renews.`,
            change,
          ),
        },
      });
  }

  /** BIL-14: what the business has, what is coming, and what else goes on its plan. */
  async view(
    tx: TenantTx,
    subscription: Subscription,
    planId: string,
    now: Date,
  ): Promise<Pick<BillingOverview, 'addons' | 'addonOffers'>> {
    const versions = await addonVersionsById(tx);
    const told = await this.told(tx);
    const caps = await aiCapVersions(tx);
    const rows = await this.inUse(tx, now);
    const held = new Set(rows.map((row) => versions.get(row.addonVersionId)!.addonId));
    const words = (version: AddonVersionNamed) => ({
      id: version.addonId,
      name: version.name,
      pricePerStationKobo: String(version.priceKobo),
      gives: termsGive(version.plans.get(planId)?.terms ?? { features: {}, limits: {} }),
    });
    return {
      addons: rows.map((row) => {
        const on = versions.get(row.addonVersionId)!;
        const follows = on.plans.get(planId)?.followsPlatform;
        const capNow = platformAiCapFor(caps, row, now);
        const terms = on.plans.get(planId)?.terms;
        const mine: AddonVersionNamed =
          follows && terms
            ? {
                ...on,
                plans: new Map([
                  [
                    planId,
                    {
                      followsPlatform: true,
                      terms: { ...terms, limits: { ...terms.limits, ai_monthly_cap_kobo: capNow } },
                    },
                  ],
                ]),
              }
            : on;
        const coming = latestFirst(versions, on.addonId).find(
          (each) => each.version > on.version && told.has(each.id),
        );
        const cap = follows
          ? caps.filter((each) => each.noticeSentAt && each.valueKobo < capNow).at(-1)
          : undefined;
        const from = coming ? told.get(coming.id)! : cap?.noticeSentAt;
        return {
          ...words(mine),
          version: on.version,
          endsAt: row.endsAt?.toISOString() ?? null,
          change:
            from && goesOn(row)
              ? {
                  at: renewalToTell(subscription, appliesFrom(from)).toISOString(),
                  ...(coming
                    ? addonStep(onPlan(mine, planId), onPlan(coming, planId)).change
                    : capChange(capNow, cap!).change),
                }
              : null,
        };
      }),
      addonOffers: [...versions.values()]
        .filter(
          (each) =>
            each.status === 'active' &&
            !held.has(each.addonId) &&
            each.plans.has(planId) &&
            latestFirst(versions, each.addonId)[0] === each,
        )
        .sort((a, b) => a.displayOrder - b.displayOrder || a.name.localeCompare(b.name))
        .map(words),
    };
  }
}

const termsOn = (version: AddonVersionNamed, planId: string): AddonTerms[] => {
  const on = version.plans.get(planId);
  return on
    ? [
        {
          addonId: version.addonId,
          versionId: version.id,
          name: version.name,
          priceKobo: version.priceKobo,
          limits: on.terms.limits,
        },
      ]
    : [];
};

/** ADM-12, BR-SUB-07, BR-SUB-08. */
export function capChange(
  before: bigint,
  { valueKobo, grandfather }: Pick<PlatformAiCapVersion, 'valueKobo' | 'grandfather'>,
): { outcome: RolloutOutcome; change: TermsChange } {
  const key = 'ai_monthly_cap_kobo';
  const words = [
    `${LIMIT_NAMES[key]}: ${limitAmount(key, before)} to ${limitAmount(key, valueKobo)}`,
  ];
  return valueKobo > before
    ? { outcome: 'now', change: { gains: words, losses: [] } }
    : { outcome: grandfather ? 'stays' : 'renewal', change: { gains: [], losses: words } };
}

const notOffered = () =>
  new NotFoundException({
    code: 'ADDON_NOT_FOUND',
    message: 'This add-on is not available for your plan.',
  });
