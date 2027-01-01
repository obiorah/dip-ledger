import { Injectable } from '@nestjs/common';
import {
  asc,
  billingNotices,
  eq,
  planRollouts,
  plans,
  planVersionFeatures,
  planVersionLimits,
  planVersions,
  scheduledPlanChanges,
  subscriptions,
  type ConsoleTx,
  type TenantTx,
} from '@dip-ledger/db';
import {
  appliesFrom,
  isFeatureKey,
  isLimitKey,
  renewalFor,
  rolloutFor,
  type PlanVersionRef,
  type RolloutDecision,
  type TermsChange,
} from '@dip-ledger/domain';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';

type Subscription = typeof subscriptions.$inferSelect;
type Scheduled = typeof scheduledPlanChanges.$inferSelect;
export type PlanVersionNamed = PlanVersionRef & { planName: string };

export const noticeDay = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

/** Every plan version with its terms. There are as many as the platform admin made: a handful. */
export async function planVersionsById(
  tx: TenantTx | ConsoleTx,
): Promise<Map<string, PlanVersionNamed>> {
  const rows = await tx
    .select({
      id: planVersions.id,
      planId: planVersions.planId,
      planName: plans.name,
      version: planVersions.version,
      price: planVersions.pricePerStationKobo,
    })
    .from(planVersions)
    .innerJoin(plans, eq(plans.id, planVersions.planId));
  const byId = new Map<string, PlanVersionNamed>(
    rows.map(({ price, ...row }) => [
      row.id,
      { ...row, terms: { pricePerStationKobo: price, features: {}, limits: {} } },
    ]),
  );
  for (const row of await tx.select().from(planVersionFeatures))
    if (isFeatureKey(row.featureKey))
      byId.get(row.planVersionId)!.terms.features[row.featureKey] = row.enabled;
  for (const row of await tx.select().from(planVersionLimits))
    if (isLimitKey(row.limitKey))
      byId.get(row.planVersionId)!.terms.limits[row.limitKey] = row.value;
  return byId;
}

/** When a business that is told now gets it: its first renewal 30 days on (BR-SUB-08). */
export function renewalToTell(
  subscription: Pick<
    Subscription,
    'currentPeriodEndsAt' | 'nextInterval' | 'billingInterval' | 'anchorDay'
  >,
  from: Date,
): Date {
  return renewalFor(
    {
      endsAt: subscription.currentPeriodEndsAt ?? from,
      interval: subscription.nextInterval ?? subscription.billingInterval ?? 'monthly',
      anchorDay: subscription.anchorDay ?? 1,
    },
    from,
  );
}

/**
 * ADM-05, ADM-10, BR-SUB-06 to BR-SUB-10 (ADR 0033): new plan versions and moves, carried out for one business.
 * The platform console only adds a rollout; each business takes it up in its own transaction, once.
 */
@Injectable()
export class PlanChangesService {
  constructor(
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  /** The change the owner was told of and that still has to come. */
  async pending(tx: TenantTx): Promise<Scheduled | null> {
    const [row] = await tx
      .select()
      .from(scheduledPlanChanges)
      .where(eq(scheduledPlanChanges.status, 'pending'));
    return row ?? null;
  }

  /**
   * BR-SUB-08: the version the period that starts at `startsAt` is on. A change whose 30 days are over counts,
   * unless the owner chose another plan than the one it was about.
   */
  async versionAt(tx: TenantTx, subscription: Subscription, startsAt: Date): Promise<string> {
    const heading = subscription.nextPlanVersionId ?? subscription.planVersionId;
    const pending = await this.pending(tx);
    if (!pending?.appliesFrom || pending.appliesFrom > startsAt) return heading;
    const versions = await planVersionsById(tx);
    return versions.get(pending.fromVersionId)!.planId === versions.get(heading)!.planId
      ? pending.toVersionId
      : heading;
  }

  /** The business is now on this version, paid for: what was waiting has come, or is no longer about it. */
  async settled(tx: TenantTx, versionId: string, now: Date): Promise<void> {
    const pending = await this.pending(tx);
    if (!pending) return;
    const versions = await planVersionsById(tx);
    const applied = pending.toVersionId === versionId;
    if (!applied && versions.get(pending.fromVersionId)!.planId === versions.get(versionId)!.planId)
      return;
    await this.end(tx, pending, applied ? 'applied' : 'replaced', now);
  }

  /**
   * Takes up every rollout this business has not had yet. True when the version it is on has changed, and with it
   * perhaps the price of a bill that is open.
   */
  async takeUp(tx: TenantTx, tenantId: string, now: Date): Promise<boolean> {
    const [subscription] = await tx.select().from(subscriptions);
    if (!subscription) return false;
    const had = new Set(
      (await tx.select({ seq: scheduledPlanChanges.rolloutSeq }).from(scheduledPlanChanges)).map(
        (row) => row.seq,
      ),
    );
    const todo = (await tx.select().from(planRollouts).orderBy(asc(planRollouts.seq))).filter(
      (rollout) => !had.has(rollout.seq),
    );
    if (todo.length === 0) return false;
    const versions = await planVersionsById(tx);
    let changed = false;
    for (const rollout of todo) {
      const to = versions.get(rollout.toVersionId)!;
      const pending = await this.pending(tx);
      const decision = rolloutFor(
        { mode: rollout.mode, fromVersionId: rollout.fromVersionId, to },
        {
          current: versions.get(subscription.planVersionId)!,
          next: subscription.nextPlanVersionId
            ? versions.get(subscription.nextPlanVersionId)!
            : null,
          pending: pending && { to: versions.get(pending.toVersionId)! },
          paysForPlan: !!subscription.billingInterval,
        },
      );
      // A business that pays for nothing is not told: it takes the latest version when it chooses a plan.
      if (!decision || (decision.outcome === 'stays' && !subscription.billingInterval)) continue;
      if (decision.dropPending && pending) await this.end(tx, pending, 'replaced', now);
      await this.carryOut(tx, tenantId, subscription, {
        seq: rollout.seq,
        from: versions.get(decision.from.id)!,
        to,
        decision,
        told: decision.sameNotice ? pending : null,
        now,
      });
      if (decision.setCurrent) {
        subscription.planVersionId = to.id;
        changed = true;
      }
      if (decision.setNext) subscription.nextPlanVersionId = to.id;
    }
    return changed;
  }

  private async carryOut(
    tx: TenantTx,
    tenantId: string,
    subscription: Subscription,
    step: {
      seq: bigint;
      from: PlanVersionNamed;
      to: PlanVersionNamed;
      decision: RolloutDecision;
      /** The notice that still counts, for a change that is no worse than what it told. */
      told: Scheduled | null;
      now: Date;
    },
  ): Promise<void> {
    const { seq: rolloutSeq, from, to, now } = step;
    const { outcome, change, setCurrent, setNext } = step.decision;
    const noticeAt = step.told?.noticeAt ?? now;
    const from30 = appliesFrom(noticeAt);
    await tx.insert(scheduledPlanChanges).values({
      tenantId,
      rolloutSeq,
      fromVersionId: from.id,
      toVersionId: to.id,
      status: ({ now: 'applied', renewal: 'pending', stays: 'kept' } as const)[outcome],
      noticeAt,
      appliesFrom: outcome === 'renewal' ? from30 : null,
      settledAt: outcome === 'renewal' ? null : now,
    });
    if (setCurrent || setNext)
      await tx
        .update(subscriptions)
        .set({
          ...(setCurrent ? { planVersionId: to.id } : {}),
          ...(setNext ? { nextPlanVersionId: to.id } : {}),
          updatedAt: now,
        })
        .where(eq(subscriptions.id, subscription.id));
    await this.audit.record(
      tx,
      { tenantId, userId: null, deviceId: null },
      {
        action: {
          now: 'subscription.plan_improved',
          renewal: 'subscription.plan_change_notice',
          stays: 'subscription.plan_kept',
        }[outcome],
        entityType: 'subscription',
        entityId: subscription.id,
        before: { plan: from.planName, version: from.version },
        after: {
          plan: to.planName,
          version: to.version,
          ...change,
          ...(outcome === 'renewal' ? { notBefore: from30.toISOString() } : {}),
        },
      },
    );
    if (outcome === 'stays') return;
    const onDay =
      outcome === 'renewal' ? noticeDay.format(renewalToTell(subscription, from30)) : null;
    await this.notifications.raise(tx, {
      tenantId,
      stationId: null,
      type: 'plan_changed',
      entityType: 'subscription',
      entityId: subscription.id,
      dedupeKey: `rollout:${rolloutSeq}`,
      params: { plan: from.planName, ...(onDay ? { onDay } : {}) },
      to: await this.notifications.owners(tx),
    });
    // BR-SUB-07 asks for a notice in the app; BR-SUB-08 for an email too.
    if (onDay)
      await tx.insert(billingNotices).values({
        tenantId,
        kind: 'plan_change',
        noticeKey: `rollout:${rolloutSeq}`,
        message: {
          subject: `Your Dip Ledger plan changes on ${onDay}`,
          text: changeEmail(
            from.planId === to.planId
              ? `Your ${from.planName} plan on Dip Ledger changes on ${onDay}, when it renews.`
              : `Your business moves from the ${from.planName} plan to the ${to.planName} plan on ${onDay}, when it renews.`,
            change,
          ),
        },
      });
  }

  private async end(tx: TenantTx, row: Scheduled, status: 'applied' | 'replaced', now: Date) {
    await tx
      .update(scheduledPlanChanges)
      .set({ status, settledAt: now })
      .where(eq(scheduledPlanChanges.id, row.id));
  }
}

export function changeEmail(what: string, { gains, losses }: TermsChange): string {
  const list = (title: string, items: string[]) =>
    items.length === 0 ? [] : ['', title, ...items.map((item) => `- ${item}`)];
  return [
    what,
    ...list('What you get less of, or pay more for:', losses),
    ...list('What you get more of, or pay less for:', gains),
    '',
    'Prices are without VAT.',
    '',
    'Until then nothing changes. Nothing you recorded is ever deleted: people, phones and stations you have stay, and what a plan no longer includes can still be seen and exported.',
    '',
    'You can compare the plans and choose another one under Plan and billing.',
  ].join('\n');
}
