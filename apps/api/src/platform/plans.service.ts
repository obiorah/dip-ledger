import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  asc,
  billingSchedule,
  coupons,
  desc,
  eq,
  inArray,
  planRollouts,
  plans,
  planVersionFeatures,
  planVersionLimits,
  planVersions,
  scheduledPlanChanges,
  subscriptions,
  tenants,
  type ConsoleDatabase,
  type ConsoleTx,
} from '@dip-ledger/db';
import {
  appliesFrom,
  compareTerms,
  DAY_MS,
  FEATURE_KEYS,
  isFeatureKey,
  isLimitKey,
  lagosMidnight,
  LIMIT_KEYS,
  rolloutFor,
  type PlanTerms,
  type RolloutRef,
} from '@dip-ledger/domain';
import type {
  CreateCouponInput,
  NewCoupon,
  PlanTermsInput,
  PlanVersionChange,
  PlatformPlans,
  RolloutPreview,
  UpdatePlanInput,
} from '@dip-ledger/contracts';
import {
  planVersionsById,
  renewalToTell,
  type PlanVersionNamed,
} from '../billing/plan-changes.service.js';
import { logAdmin, type PlatformAdmin } from './admin-log.js';
import { CONSOLE_DATABASE } from './console-database.js';

type Versions = Map<string, PlanVersionNamed>;
interface Move {
  fromVersionId: string;
  toVersionId: string;
}

/**
 * ADM-05, ADM-10, BIL-01, BR-SUB-06 to BR-SUB-10 (ADR 0033): the plans. A version is added and never changed, and
 * with it a rollout, which the worker carries out for each business. Nothing here touches a business's own rows.
 */
@Injectable()
export class PlansService {
  constructor(@Inject(CONSOLE_DATABASE) private readonly database: ConsoleDatabase | null) {}

  read(): Promise<PlatformPlans> {
    return this.database!.tx(async (tx) => {
      const versions = await planVersionsById(tx);
      const created = new Map(
        (
          await tx.select({ id: planVersions.id, at: planVersions.createdAt }).from(planVersions)
        ).map((row) => [row.id, row.at]),
      );
      const subscribers = await tx
        .select({ on: subscriptions.planVersionId, interval: subscriptions.billingInterval })
        .from(subscriptions);
      const rows = await tx.select().from(plans).orderBy(asc(plans.displayOrder), asc(plans.id));
      const rollouts = await tx
        .select()
        .from(planRollouts)
        .orderBy(desc(planRollouts.seq))
        .limit(50);
      const scheduled = await tx
        .select({ seq: scheduledPlanChanges.rolloutSeq, status: scheduledPlanChanges.status })
        .from(scheduledPlanChanges);
      const named = (id: string) => `${versions.get(id)!.planName} v${versions.get(id)!.version}`;
      return {
        plans: rows.map((plan) => ({
          id: plan.id,
          key: plan.key,
          name: plan.name,
          status: plan.status as 'draft' | 'active' | 'retired',
          versions: [...versions.values()]
            .filter((version) => version.planId === plan.id)
            .sort((a, b) => b.version - a.version)
            .map((version) => {
              const on = subscribers.filter((row) => row.on === version.id);
              const paying = on.filter((row) => row.interval).length;
              return {
                id: version.id,
                version: version.version,
                ...wire(version.terms),
                createdAt: created.get(version.id)!.toISOString(),
                paying,
                others: on.length - paying,
              };
            }),
        })),
        changes: rollouts.map((row) => ({
          seq: String(row.seq),
          mode: row.mode,
          from: row.fromVersionId && named(row.fromVersionId),
          to: named(row.toVersionId),
          reason: row.reason,
          createdAt: row.createdAt.toISOString(),
          waiting: scheduled.filter((each) => each.seq === row.seq && each.status === 'pending')
            .length,
          applied: scheduled.filter((each) => each.seq === row.seq && each.status === 'applied')
            .length,
        })),
        coupons: (await tx.select().from(coupons).orderBy(desc(coupons.createdAt))).map((row) => ({
          id: row.id,
          code: row.code,
          kind: row.kind,
          percentBp: row.percentBp,
          amountKobo: row.amountKobo === null ? null : String(row.amountKobo),
          months: row.months,
          maxRedemptions: row.maxRedemptions,
          redemptions: row.redemptions,
          endsAt: row.endsAt?.toISOString() ?? null,
          active: row.active,
        })),
      };
    });
  }

  /** BIL-01: a new plan is a draft, which nobody sees until it is activated. */
  async create(
    admin: PlatformAdmin,
    { name, terms }: { name: string; terms: PlanTermsInput },
  ): Promise<{ id: string }> {
    const checked = termsOf(terms);
    return this.database!.tx(async (tx) => {
      const all = await tx.select().from(plans);
      const key = keyOf(name);
      if (all.some((plan) => plan.key === key)) throw taken();
      const [plan] = await tx
        .insert(plans)
        .values({
          key,
          name,
          status: 'draft',
          displayOrder: Math.max(0, ...all.map((each) => each.displayOrder)) + 1,
        })
        .returning({ id: plans.id });
      await this.addVersion(tx, plan!.id, 1, checked);
      await logAdmin(tx, admin, {
        action: 'plan.created',
        entityType: 'plan',
        entityId: plan!.id,
        after: { name, ...wire(checked) },
      });
      return plan!;
    });
  }

  /** ADM-05, BR-SUB-10: rename, activate, retire. A plan is never deleted. */
  async update(admin: PlatformAdmin, planId: string, input: UpdatePlanInput): Promise<void> {
    await this.database!.tx(async (tx) => {
      const all = await tx.select().from(plans);
      const plan = all.find((each) => each.id === planId);
      if (!plan) throw noPlan();
      if (input.name && all.some((each) => each.id !== planId && each.name === input.name))
        throw taken();
      if (input.status === 'retired') {
        if (plan.status === 'draft')
          throw invalid('A draft was never offered, so it stays a draft.');
        if (!all.some((each) => each.id !== planId && each.status === 'active'))
          throw invalid('This is the last plan people can choose. Activate another one first.');
      }
      const set = {
        ...(input.name && input.name !== plan.name ? { name: input.name } : {}),
        ...(input.status && input.status !== plan.status ? { status: input.status } : {}),
      };
      if (Object.keys(set).length === 0) return;
      await tx.update(plans).set(set).where(eq(plans.id, planId));
      await logAdmin(tx, admin, {
        action: 'plan.updated',
        entityType: 'plan',
        entityId: planId,
        before: { name: plan.name, status: plan.status },
        after: { name: plan.name, status: plan.status, ...set },
      });
    });
  }

  async reorder(admin: PlatformAdmin, ids: string[]): Promise<void> {
    await this.database!.tx(async (tx) => {
      const all = await tx.select().from(plans).orderBy(asc(plans.displayOrder), asc(plans.id));
      if (ids.length !== all.length || all.some((plan) => !ids.includes(plan.id)))
        throw new ConflictException({
          code: 'PLANS_CHANGED',
          message: 'The plans changed meanwhile. Load the page again.',
        });
      for (const [index, id] of ids.entries())
        await tx
          .update(plans)
          .set({ displayOrder: index + 1 })
          .where(eq(plans.id, id));
      const names = (order: string[]) =>
        order.map((id) => all.find((plan) => plan.id === id)!.name).join(', ');
      await logAdmin(tx, admin, {
        action: 'plan.reordered',
        entityType: 'plan',
        before: { order: names(all.map((plan) => plan.id)) },
        after: { order: names(ids) },
      });
    });
  }

  previewVersion(
    planId: string,
    input: PlanVersionChange,
    now = new Date(),
  ): Promise<RolloutPreview> {
    return this.database!.tx(async (tx) => {
      const { rollout, latest, versions } = await this.newVersion(tx, planId, input);
      return preview(tx, versions, rollout, latest.terms, now);
    });
  }

  /** BR-SUB-06: every change of a price, a feature or a limit is a new version. */
  async publishVersion(
    admin: PlatformAdmin,
    planId: string,
    { reason, ...input }: PlanVersionChange & { reason: string },
  ): Promise<void> {
    await this.database!.tx(async (tx) => {
      const { rollout, latest, versions } = await this.newVersion(tx, planId, input);
      const { to } = rollout;
      const id = await this.addVersion(tx, planId, to.version, to.terms);
      await tx
        .insert(planRollouts)
        .values({ mode: input.mode, toVersionId: id, reason, createdBy: admin.adminId });
      await this.wake(tx, versions, rollout);
      await logAdmin(tx, admin, {
        action: 'plan.version',
        entityType: 'plan',
        entityId: planId,
        before: { version: latest.version, ...wire(latest.terms) },
        after: { version: to.version, ...wire(to.terms), mode: input.mode },
        reason,
      });
    });
  }

  previewMove(move: Move, now = new Date()): Promise<RolloutPreview> {
    return this.database!.tx(async (tx) => {
      const { rollout, from, versions } = await this.moveOf(tx, move);
      return preview(tx, versions, rollout, from.terms, now);
    });
  }

  /** ADM-10, BR-SUB-10. */
  async move(admin: PlatformAdmin, { reason, ...move }: Move & { reason: string }): Promise<void> {
    await this.database!.tx(async (tx) => {
      const { rollout, from, to, versions } = await this.moveOf(tx, move);
      await tx
        .insert(planRollouts)
        .values({ mode: 'move', ...move, reason, createdBy: admin.adminId });
      await this.wake(tx, versions, rollout);
      await logAdmin(tx, admin, {
        action: 'plan.moved',
        entityType: 'plan_version',
        entityId: from.id,
        before: { plan: from.planName, version: from.version },
        after: { plan: to.planName, version: to.version },
        reason,
      });
    });
  }

  // ---- BIL-09: coupons

  async createCoupon(admin: PlatformAdmin, input: NewCoupon, now = new Date()): Promise<void> {
    const endsAt = input.lastDay ? new Date(lagosMidnight(input.lastDay).getTime() + DAY_MS) : null;
    if (endsAt && endsAt <= now) throw invalid('Choose today or a later day.');
    if (input.amountKobo !== undefined && BigInt(input.amountKobo) === 0n)
      throw invalid('Enter an amount above zero.');
    await this.database!.tx(async (tx) => {
      const [made] = await tx
        .insert(coupons)
        .values({
          code: input.code,
          kind: input.percentBp === undefined ? 'fixed' : 'percent',
          percentBp: input.percentBp ?? null,
          amountKobo: input.amountKobo === undefined ? null : BigInt(input.amountKobo),
          months: input.months,
          maxRedemptions: input.maxRedemptions,
          endsAt,
        })
        .onConflictDoNothing({ target: coupons.code })
        .returning({ id: coupons.id });
      if (!made)
        throw new ConflictException({
          code: 'COUPON_EXISTS',
          message: 'There is a coupon with this code already.',
        });
      await logAdmin(tx, admin, {
        action: 'coupon.created',
        entityType: 'coupon',
        entityId: input.code,
        after: input satisfies CreateCouponInput,
      });
    });
  }

  /** Nobody can take it any more. Who took it keeps it for its months. */
  async endCoupon(admin: PlatformAdmin, id: string): Promise<void> {
    await this.database!.tx(async (tx) => {
      const [ended] = await tx
        .update(coupons)
        .set({ active: false })
        .where(and(eq(coupons.id, id), eq(coupons.active, true)))
        .returning({ code: coupons.code });
      if (!ended)
        throw new NotFoundException({
          code: 'COUPON_NOT_FOUND',
          message: 'This coupon has ended already.',
        });
      await logAdmin(tx, admin, {
        action: 'coupon.ended',
        entityType: 'coupon',
        entityId: ended.code,
        before: { active: true },
        after: { active: false },
      });
    });
  }

  // ----

  private async newVersion(tx: ConsoleTx, planId: string, input: PlanVersionChange) {
    const terms = termsOf(input.terms);
    // Two admins at once take turns, and the second is told of the first's version.
    const [plan] = await tx.select().from(plans).where(eq(plans.id, planId)).for('update');
    if (!plan) throw noPlan();
    const versions = await planVersionsById(tx);
    const latest = [...versions.values()]
      .filter((version) => version.planId === planId)
      .sort((a, b) => b.version - a.version)[0]!;
    if (latest.version !== input.basedOn)
      throw new ConflictException({
        code: 'PLAN_CHANGED',
        message: `Version ${latest.version} was made meanwhile. Load the page again.`,
      });
    const { gains, losses } = compareTerms(latest.terms, terms);
    if (gains.length + losses.length === 0) throw invalid('Nothing is different yet.');
    const to = { id: 'new', planId, planName: plan.name, version: latest.version + 1, terms };
    const rollout: RolloutRef = { mode: input.mode, fromVersionId: null, to };
    return { rollout, latest, versions };
  }

  private async moveOf(tx: ConsoleTx, move: Move) {
    const versions = await planVersionsById(tx);
    const [from, to] = [versions.get(move.fromVersionId), versions.get(move.toVersionId)];
    if (!from || !to) throw noPlan();
    if (from.id === to.id) throw invalid('Choose another plan or version to move to.');
    const rows = await tx
      .select()
      .from(plans)
      .where(inArray(plans.id, [from.planId, to.planId]));
    const status = (id: string) => rows.find((plan) => plan.id === id)!.status;
    if (status(to.planId) === 'draft') throw invalid('A draft cannot have businesses on it yet.');
    const newest = ![...versions.values()].some(
      (each) => each.planId === from.planId && each.version > from.version,
    );
    // Else businesses could still choose it while everybody is being moved away.
    if (newest && status(from.planId) === 'active')
      throw invalid(`New businesses can still choose ${from.planName}. Retire it first.`);
    const rollout: RolloutRef = { mode: 'move', fromVersionId: from.id, to };
    return { rollout, from, to, versions };
  }

  private async addVersion(tx: ConsoleTx, planId: string, version: number, terms: PlanTerms) {
    const [made] = await tx
      .insert(planVersions)
      .values({ planId, version, pricePerStationKobo: terms.pricePerStationKobo })
      .returning({ id: planVersions.id });
    const planVersionId = made!.id;
    await tx.insert(planVersionFeatures).values(
      FEATURE_KEYS.map((featureKey) => ({
        planVersionId,
        featureKey,
        enabled: !!terms.features[featureKey],
      })),
    );
    await tx
      .insert(planVersionLimits)
      .values(
        LIMIT_KEYS.map((limitKey) => ({ planVersionId, limitKey, value: terms.limits[limitKey]! })),
      );
    return planVersionId;
  }

  /** The worker looks at the businesses it is about within a minute; at the others when they are due. */
  private async wake(tx: ConsoleTx, versions: Versions, rollout: RolloutRef): Promise<void> {
    await wakeNow(
      tx,
      (await concerned(tx, versions, rollout)).map(({ row }) => row.tenantId),
    );
  }
}

/** The businesses a rollout is about, and what it does to each. The worker decides with the same function. */
async function concerned(tx: ConsoleTx, versions: Versions, rollout: RolloutRef) {
  const rows = await tx
    .select({
      tenantId: subscriptions.tenantId,
      name: tenants.name,
      planVersionId: subscriptions.planVersionId,
      nextPlanVersionId: subscriptions.nextPlanVersionId,
      billingInterval: subscriptions.billingInterval,
      nextInterval: subscriptions.nextInterval,
      currentPeriodEndsAt: subscriptions.currentPeriodEndsAt,
      anchorDay: subscriptions.anchorDay,
    })
    .from(subscriptions)
    .innerJoin(tenants, eq(tenants.id, subscriptions.tenantId))
    .orderBy(asc(tenants.name));
  const pending = new Map(
    (
      await tx
        .select({
          tenantId: scheduledPlanChanges.tenantId,
          to: scheduledPlanChanges.toVersionId,
          appliesFrom: scheduledPlanChanges.appliesFrom,
        })
        .from(scheduledPlanChanges)
        .where(eq(scheduledPlanChanges.status, 'pending'))
    ).map((row) => [row.tenantId, row]),
  );
  return rows.flatMap((row) => {
    const told = pending.get(row.tenantId);
    const decision = rolloutFor(rollout, {
      current: versions.get(row.planVersionId)!,
      next: row.nextPlanVersionId ? versions.get(row.nextPlanVersionId)! : null,
      pending: told ? { to: versions.get(told.to)! } : null,
      paysForPlan: !!row.billingInterval,
    });
    return decision ? [{ row, decision, told }] : [];
  });
}

async function preview(
  tx: ConsoleTx,
  versions: Versions,
  rollout: RolloutRef,
  before: PlanTerms,
  now: Date,
): Promise<RolloutPreview> {
  const businesses = (await concerned(tx, versions, rollout)).map(({ row, decision, told }) => {
    const from = versions.get(decision.from.id)!;
    const earliest = decision.sameNotice && told?.appliesFrom ? told.appliesFrom : appliesFrom(now);
    return {
      tenantId: row.tenantId,
      name: row.name,
      plan: from.planName,
      version: from.version,
      outcome: decision.outcome,
      at: decision.outcome === 'renewal' ? renewalToTell(row, earliest).toISOString() : null,
      ...decision.change,
    };
  });
  return {
    ...compareTerms(before, rollout.to.terms),
    ...countOutcomes(businesses),
    businesses,
  };
}

/** The fixed key a plan or an add-on gets from its first name. */
export function keyOf(name: string): string {
  const key = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  if (!key) throw invalid('Use letters or digits in the name.');
  return key;
}

/** The worker looks at these businesses within a minute. */
export async function wakeNow(tx: ConsoleTx, tenantIds: string[]): Promise<void> {
  if (tenantIds.length > 0)
    await tx
      .update(billingSchedule)
      .set({ nextAt: new Date() })
      .where(inArray(billingSchedule.tenantId, tenantIds));
}

export const countOutcomes = (businesses: RolloutPreview['businesses']) => {
  const count = (outcome: string) => businesses.filter((each) => each.outcome === outcome).length;
  return { now: count('now'), renewal: count('renewal'), stays: count('stays') };
};

/** BIL-12: only keys that the code knows. */
export function knownKeys(features: readonly string[], limits: object): void {
  const wrong = [
    ...features.filter((key) => !isFeatureKey(key)),
    ...Object.keys(limits).filter((key) => !isLimitKey(key)),
  ];
  if (wrong.length > 0) throw invalid(`There is no feature or limit called ${wrong.join(', ')}.`);
}

/** BIL-12: every limit said, so that none is zero by mistake. */
function termsOf({ pricePerStationKobo, features, limits }: PlanTermsInput): PlanTerms {
  knownKeys(features, limits);
  const missing = LIMIT_KEYS.filter((key) => limits[key] === undefined);
  if (missing.length > 0) throw invalid(`Enter a number, or unlimited, for ${missing.join(', ')}.`);
  return {
    pricePerStationKobo: BigInt(pricePerStationKobo),
    features: Object.fromEntries(features.map((key) => [key, true])),
    limits: Object.fromEntries(
      Object.entries(limits).map(([key, value]) => [key, value === null ? null : BigInt(value)]),
    ),
  };
}

const wire = (terms: PlanTerms) => ({
  pricePerStationKobo: String(terms.pricePerStationKobo),
  features: Object.fromEntries(FEATURE_KEYS.map((key) => [key, !!terms.features[key]])),
  limits: Object.fromEntries(
    LIMIT_KEYS.map((key) => {
      const value = terms.limits[key];
      return [key, value === undefined ? '0' : value === null ? null : String(value)];
    }),
  ),
});

export const invalid = (message: string) =>
  new BadRequestException({ code: 'INVALID_PLAN', message });
const noPlan = () =>
  new NotFoundException({ code: 'PLAN_NOT_FOUND', message: 'There is no such plan or version.' });
const taken = () =>
  new ConflictException({
    code: 'PLAN_EXISTS',
    message: 'There is a plan with this name already.',
  });
