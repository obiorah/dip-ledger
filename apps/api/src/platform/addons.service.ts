import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  addonChangeNotices,
  addons,
  addonVersionFeatures,
  addonVersionLimits,
  addonVersionPlans,
  addonVersions,
  and,
  asc,
  eq,
  isNotNull,
  isNull,
  planVersions,
  platformAiCapVersions,
  plans,
  subscriptionAddons,
  subscriptions,
  tenants,
  type ConsoleDatabase,
  type ConsoleTx,
} from '@dip-ledger/db';
import {
  addonStep,
  appliesFrom,
  LIMIT_KEYS,
  platformAiCapFor,
  type LimitKey,
  type PlanTerms,
  type TermsChange,
} from '@dip-ledger/domain';
import type {
  AddonTermsInput,
  AddonVersionChange,
  AiCapChange,
  PlatformAddons,
  RolloutPreview,
  UpdatePlanInput,
} from '@dip-ledger/contracts';
import {
  addonVersionsById,
  capChange,
  onPlan,
  type AddonVersionNamed,
} from '../billing/addons.service.js';
import { renewalToTell } from '../billing/plan-changes.service.js';
import { logAdmin, type PlatformAdmin } from './admin-log.js';
import { CONSOLE_DATABASE } from './console-database.js';
import { countOutcomes, invalid, keyOf, knownKeys, wakeNow } from './plans.service.js';

const AI_CAP = 'ai_monthly_cap_kobo';

/**
 * BIL-13, ADM-05, ADM-12 (ADR 0033): add-ons and the platform-wide AI cap. Versions are added and never changed; the
 * worker tells each business and carries the change out (AddonsService).
 */
@Injectable()
export class PlatformAddonsService {
  constructor(@Inject(CONSOLE_DATABASE) private readonly database: ConsoleDatabase | null) {}

  read(): Promise<PlatformAddons> {
    return this.database!.tx(async (tx) => {
      const versions = [...(await addonVersionsById(tx)).values()];
      const holders = await tx
        .select({ on: subscriptionAddons.addonVersionId })
        .from(subscriptionAddons)
        .where(goingOn);
      const rows = await tx.select().from(addons).orderBy(asc(addons.displayOrder), asc(addons.id));
      const caps = await tx
        .select()
        .from(platformAiCapVersions)
        .orderBy(asc(platformAiCapVersions.createdAt));
      return {
        addons: rows.map((addon) => ({
          id: addon.id,
          name: addon.name,
          status: addon.status as 'draft' | 'active' | 'retired',
          versions: versions
            .filter((each) => each.addonId === addon.id)
            .sort((a, b) => b.version - a.version)
            .map((each) => ({
              id: each.id,
              version: each.version,
              createdAt: each.createdAt.toISOString(),
              terms: wire(each),
              subscribers: holders.filter((row) => row.on === each.id).length,
            })),
        })),
        plans: await tx
          .select({ id: plans.id, name: plans.name })
          .from(plans)
          .orderBy(asc(plans.displayOrder), asc(plans.id)),
        aiCaps: caps.reverse().map((cap) => ({
          id: cap.id,
          valueKobo: String(cap.valueKobo),
          grandfather: cap.grandfather,
          reason: cap.reason,
          createdAt: cap.createdAt.toISOString(),
        })),
      };
    });
  }

  /** ADM-05: a new add-on is a draft, which nobody sees until it is offered. */
  async create(
    admin: PlatformAdmin,
    { name, terms }: { name: string; terms: AddonTermsInput },
  ): Promise<{ id: string }> {
    return this.database!.tx(async (tx) => {
      await checkTerms(tx, terms);
      const all = await tx.select().from(addons);
      const key = keyOf(name);
      if (all.some((each) => each.key === key || each.name === name)) throw taken();
      const [addon] = await tx
        .insert(addons)
        .values({
          key,
          name,
          status: 'draft',
          displayOrder: Math.max(0, ...all.map((each) => each.displayOrder)) + 1,
        })
        .returning({ id: addons.id });
      await this.addVersion(tx, addon!.id, 1, 'renewal', terms);
      await logAdmin(tx, admin, {
        action: 'addon.created',
        entityType: 'addon',
        entityId: addon!.id,
        after: { name, ...terms },
      });
      return addon!;
    });
  }

  /** ADM-05: rename, offer, retire. Who has a retired add-on keeps it. */
  async update(admin: PlatformAdmin, id: string, input: UpdatePlanInput): Promise<void> {
    await this.database!.tx(async (tx) => {
      const all = await tx.select().from(addons);
      const addon = all.find((each) => each.id === id);
      if (!addon) throw noAddon();
      if (input.name && all.some((each) => each.id !== id && each.name === input.name))
        throw taken();
      if (input.status === 'retired' && addon.status === 'draft')
        throw invalid('A draft was never offered, so it stays a draft.');
      const set = {
        ...(input.name && input.name !== addon.name ? { name: input.name } : {}),
        ...(input.status && input.status !== addon.status ? { status: input.status } : {}),
      };
      if (Object.keys(set).length === 0) return;
      await tx.update(addons).set(set).where(eq(addons.id, id));
      await logAdmin(tx, admin, {
        action: 'addon.updated',
        entityType: 'addon',
        entityId: id,
        before: { name: addon.name, status: addon.status },
        after: { name: addon.name, status: addon.status, ...set },
      });
    });
  }

  async reorder(admin: PlatformAdmin, ids: string[]): Promise<void> {
    await this.database!.tx(async (tx) => {
      const all = await tx.select().from(addons).orderBy(asc(addons.displayOrder), asc(addons.id));
      if (ids.length !== all.length || all.some((each) => !ids.includes(each.id)))
        throw new ConflictException({
          code: 'ADDONS_CHANGED',
          message: 'The add-ons changed meanwhile. Load the page again.',
        });
      for (const [index, id] of ids.entries())
        await tx
          .update(addons)
          .set({ displayOrder: index + 1 })
          .where(eq(addons.id, id));
      const names = (order: string[]) =>
        order.map((id) => all.find((each) => each.id === id)!.name).join(', ');
      await logAdmin(tx, admin, {
        action: 'addon.reordered',
        entityType: 'addon',
        before: { order: names(all.map((each) => each.id)) },
        after: { order: names(ids) },
      });
    });
  }

  previewVersion(id: string, input: AddonVersionChange, now = new Date()): Promise<RolloutPreview> {
    return this.database!.tx(async (tx) => {
      const { latest, next } = await this.newVersion(tx, id, input);
      const businesses = await this.reached(tx, latest, next, now);
      return {
        ...difference(latest, next, await planNames(tx)),
        ...countOutcomes(businesses),
        businesses,
      };
    });
  }

  /** BR-SUB-06: every change is a new version. */
  async publishVersion(
    admin: PlatformAdmin,
    id: string,
    { reason, ...input }: AddonVersionChange & { reason: string },
  ): Promise<void> {
    await this.database!.tx(async (tx) => {
      const { latest, next } = await this.newVersion(tx, id, input);
      const reached = await this.reached(tx, latest, next, new Date());
      await this.addVersion(tx, id, next.version, input.mode, input.terms);
      await wakeNow(
        tx,
        reached.map((each) => each.tenantId),
      );
      await logAdmin(tx, admin, {
        action: 'addon.version',
        entityType: 'addon',
        entityId: id,
        before: { version: latest.version, ...wire(latest) },
        after: { version: next.version, ...input.terms, mode: input.mode },
        reason,
      });
    });
  }

  previewAiCap(input: AiCapChange, now = new Date()): Promise<RolloutPreview> {
    return this.database!.tx(async (tx) => {
      const { businesses, before, cap } = await this.capReaches(tx, input, now);
      return { ...capChange(before, cap).change, ...countOutcomes(businesses), businesses };
    });
  }

  /** ADM-12: a new value of the cap that every add-on follows unless it has its own. */
  async setAiCap(
    admin: PlatformAdmin,
    { reason, ...input }: AiCapChange & { reason: string },
    now = new Date(),
  ): Promise<void> {
    await this.database!.tx(async (tx) => {
      const { businesses, before, cap } = await this.capReaches(tx, input, now);
      await tx
        .insert(platformAiCapVersions)
        .values({ ...cap, effectiveAt: now, createdAt: now, createdBy: admin.adminId, reason });
      await wakeNow(
        tx,
        businesses.map((each) => each.tenantId),
      );
      await logAdmin(tx, admin, {
        action: 'ai_cap.changed',
        entityType: 'platform_ai_cap',
        before: { valueKobo: String(before) },
        after: { valueKobo: input.valueKobo, mode: input.mode },
        reason,
      });
    });
  }

  // ----

  private async capReaches(tx: ConsoleTx, input: AiCapChange, now: Date) {
    const caps = await tx
      .select()
      .from(platformAiCapVersions)
      .orderBy(asc(platformAiCapVersions.createdAt));
    const before = caps.at(-1)?.valueKobo ?? 0n;
    const cap = { valueKobo: BigInt(input.valueKobo), grandfather: input.mode === 'grandfather' };
    if (cap.valueKobo === before) throw invalid('That is the cap now.');
    const told = await tx
      .select({
        tenantId: addonChangeNotices.tenantId,
        cap: addonChangeNotices.aiCapVersionId,
        at: addonChangeNotices.noticedAt,
      })
      .from(addonChangeNotices)
      .where(isNotNull(addonChangeNotices.aiCapVersionId));
    const versions = await addonVersionsById(tx);
    const businesses: RolloutPreview['businesses'] = [];
    for (const holder of await holders(tx)) {
      const on = versions.get(holder.addonVersionId)!;
      if (!on.plans.get(holder.planId)?.followsPlatform) continue;
      if (businesses.some((each) => each.tenantId === holder.tenantId)) continue;
      const mine = platformAiCapFor(
        caps.map((each) => ({
          ...each,
          noticeSentAt:
            told.find((row) => row.tenantId === holder.tenantId && row.cap === each.id)?.at ??
            each.noticeSentAt,
        })),
        holder,
        now,
      );
      if (mine === cap.valueKobo) continue;
      businesses.push(business(holder, on, capChange(mine, cap), now));
    }
    return { businesses, before, cap };
  }

  private async newVersion(tx: ConsoleTx, addonId: string, input: AddonVersionChange) {
    await checkTerms(tx, input.terms);
    // Two admins at once take turns, and the second is told of the first's version.
    const [addon] = await tx.select().from(addons).where(eq(addons.id, addonId)).for('update');
    if (!addon) throw noAddon();
    const latest = [...(await addonVersionsById(tx)).values()]
      .filter((each) => each.addonId === addonId)
      .sort((a, b) => b.version - a.version)[0]!;
    if (latest.version !== input.basedOn)
      throw new ConflictException({
        code: 'ADDON_CHANGED',
        message: `Version ${latest.version} was made meanwhile. Load the page again.`,
      });
    if (same(wire(latest), input.terms)) throw invalid('Nothing is different yet.');
    const [cap] = (
      await tx.select().from(platformAiCapVersions).orderBy(asc(platformAiCapVersions.createdAt))
    ).slice(-1);
    const next: AddonVersionNamed = {
      ...latest,
      id: 'new',
      version: latest.version + 1,
      mode: input.mode,
      priceKobo: BigInt(input.terms.pricePerStationKobo),
      plans: new Map(
        input.terms.plans.map((on) => [
          on.planId,
          {
            followsPlatform: on.limits[AI_CAP] === 'platform',
            terms: {
              pricePerStationKobo: BigInt(input.terms.pricePerStationKobo),
              features: Object.fromEntries(on.features.map((key) => [key, true])),
              limits: Object.fromEntries(
                Object.entries(on.limits).map(([key, value]) => [
                  key,
                  value === 'platform'
                    ? (cap?.valueKobo ?? 0n)
                    : value === null
                      ? null
                      : BigInt(value),
                ]),
              ),
            } satisfies PlanTerms,
          },
        ]),
      ),
    };
    return { latest, next };
  }

  /** The businesses that have an older version, and what the new one does to each. */
  private async reached(
    tx: ConsoleTx,
    latest: AddonVersionNamed,
    next: AddonVersionNamed,
    now: Date,
  ): Promise<RolloutPreview['businesses']> {
    const versions = await addonVersionsById(tx);
    return (await holders(tx)).flatMap((holder) => {
      const on = versions.get(holder.addonVersionId)!;
      return on.addonId === latest.addonId
        ? [
            business(
              holder,
              on,
              addonStep(onPlan(on, holder.planId), onPlan(next, holder.planId)),
              now,
            ),
          ]
        : [];
    });
  }

  private async addVersion(
    tx: ConsoleTx,
    addonId: string,
    version: number,
    mode: 'renewal' | 'grandfather',
    terms: AddonTermsInput,
  ): Promise<void> {
    const [made] = await tx
      .insert(addonVersions)
      .values({ addonId, version, mode, pricePerStationKobo: BigInt(terms.pricePerStationKobo) })
      .returning({ id: addonVersions.id });
    const addonVersionId = made!.id;
    for (const { planId, features, limits } of terms.plans) {
      await tx.insert(addonVersionPlans).values({ addonVersionId, planId });
      if (features.length > 0)
        await tx
          .insert(addonVersionFeatures)
          .values(
            features.map((featureKey) => ({ addonVersionId, planId, featureKey, enabled: true })),
          );
      const rows = Object.entries(limits);
      if (rows.length > 0)
        await tx.insert(addonVersionLimits).values(
          rows.map(([limitKey, value]) => ({
            addonVersionId,
            planId,
            limitKey,
            value: value === null || value === 'platform' ? null : BigInt(value),
            followsPlatform: value === 'platform',
          })),
        );
    }
  }
}

type Holder = Awaited<ReturnType<typeof holders>>[number];
const goingOn = and(eq(subscriptionAddons.status, 'active'), isNull(subscriptionAddons.endsAt));

const holders = (tx: ConsoleTx) =>
  tx
    .select({
      tenantId: tenants.id,
      name: tenants.name,
      planId: planVersions.planId,
      addonVersionId: subscriptionAddons.addonVersionId,
      startedAt: subscriptionAddons.startedAt,
      currentPeriodStartedAt: subscriptionAddons.currentPeriodStartedAt,
      currentPeriodEndsAt: subscriptions.currentPeriodEndsAt,
      billingInterval: subscriptions.billingInterval,
      nextInterval: subscriptions.nextInterval,
      anchorDay: subscriptions.anchorDay,
    })
    .from(subscriptionAddons)
    .innerJoin(tenants, eq(tenants.id, subscriptionAddons.tenantId))
    .innerJoin(subscriptions, eq(subscriptions.tenantId, subscriptionAddons.tenantId))
    .innerJoin(planVersions, eq(planVersions.id, subscriptions.planVersionId))
    .where(goingOn)
    .orderBy(asc(tenants.name));

const business = (
  holder: Holder,
  on: AddonVersionNamed,
  { outcome, change }: { outcome: 'now' | 'renewal' | 'stays'; change: TermsChange },
  now: Date,
): RolloutPreview['businesses'][number] => ({
  tenantId: holder.tenantId,
  name: holder.name,
  plan: on.name,
  version: on.version,
  outcome,
  at: outcome === 'renewal' ? renewalToTell(holder, appliesFrom(now)).toISOString() : null,
  ...change,
});

const planNames = async (tx: ConsoleTx) =>
  tx.select({ id: plans.id, name: plans.name }).from(plans).orderBy(asc(plans.displayOrder));

/** What is better and worse, on each plan. */
function difference(
  latest: AddonVersionNamed,
  next: AddonVersionNamed,
  all: { id: string; name: string }[],
): TermsChange {
  const result: TermsChange = { gains: [], losses: [] };
  for (const plan of all) {
    if (!latest.plans.has(plan.id) && !next.plans.has(plan.id)) continue;
    if (!latest.plans.has(plan.id)) {
      result.gains.push(`${plan.name}: the add-on can now be added`);
      continue;
    }
    const { change } = addonStep(onPlan(latest, plan.id), onPlan(next, plan.id));
    for (const key of ['gains', 'losses'] as const)
      result[key].push(...change[key].map((item) => `${plan.name}: ${item}`));
  }
  return result;
}

/** BIL-12, ADM-12: only keys that the code knows, and only the AI cap can follow the platform. */
async function checkTerms(tx: ConsoleTx, { plans: on }: AddonTermsInput): Promise<void> {
  const known = new Set((await tx.select({ id: plans.id }).from(plans)).map((row) => row.id));
  if (
    new Set(on.map((each) => each.planId)).size < on.length ||
    on.some((each) => !known.has(each.planId))
  )
    throw invalid('Choose each plan once.');
  for (const { features, limits } of on) {
    knownKeys(features, limits);
    if (Object.entries(limits).some(([key, value]) => value === 'platform' && key !== AI_CAP))
      throw invalid('Only the AI cap can follow the platform’s.');
  }
}

/** As the console sends it: what gives nothing is left out. */
function wire(version: AddonVersionNamed): AddonTermsInput {
  return {
    pricePerStationKobo: String(version.priceKobo),
    plans: [...version.plans].map(([planId, { terms, followsPlatform }]) => ({
      planId,
      features: Object.entries(terms.features).flatMap(([key, on]) => (on ? [key] : [])),
      limits: Object.fromEntries(
        LIMIT_KEYS.flatMap((key: LimitKey) => {
          if (key === AI_CAP && followsPlatform) return [[key, 'platform']];
          const value = terms.limits[key];
          return value === undefined || value === 0n
            ? []
            : [[key, value === null ? null : String(value)]];
        }),
      ),
    })),
  };
}

const same = (a: AddonTermsInput, b: AddonTermsInput): boolean => {
  const flat = (terms: AddonTermsInput) =>
    JSON.stringify([
      terms.pricePerStationKobo,
      ...terms.plans
        .map((on) => [
          on.planId,
          [...on.features].sort(),
          Object.entries(on.limits)
            .filter(([, value]) => value !== '0')
            .sort(),
        ])
        .sort(),
    ]);
  return flat(a) === flat(b);
};

const noAddon = () =>
  new NotFoundException({ code: 'ADDON_NOT_FOUND', message: 'There is no such add-on.' });
const taken = () =>
  new ConflictException({
    code: 'ADDON_EXISTS',
    message: 'There is an add-on with this name already.',
  });
