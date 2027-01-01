import { Inject, Injectable } from '@nestjs/common';
import {
  addons,
  addonVersions,
  and,
  asc,
  billingAuthorizations,
  billingBills,
  billingCoupons,
  billingInvoices,
  billingPayments,
  desc,
  eq,
  gt,
  isNull,
  or,
  planVersionFeatures,
  planVersionLimits,
  planVersions,
  plans,
  sql,
  subscriptionAddons,
  tenantOverrides,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  compareTerms,
  LIMIT_KEYS,
  overrideText,
  subscriptionState,
  type BillingInterval,
} from '@dip-ledger/domain';
import type { BillingOverview, BillingPlan, PlanOffer } from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../database/database.module.js';
import { EntitlementService, overrideInForce } from '../auth/entitlement.service.js';
import {
  amounts,
  BillingService,
  graceDaysLeft,
  transferDetails,
  type Caller,
} from './billing.service.js';
import { invoiceNumber } from './invoice-pdf.js';
import { Paystack } from './paystack.js';
import { planVersionsById, PlanChangesService, renewalToTell } from './plan-changes.service.js';
import { invoiceSeller, supportContact, transferAccount, vatRateNow } from './platform-settings.js';

const iso = (at: Date | null) => at?.toISOString() ?? null;

/** What the billing page shows. Nothing here has an authorisation code in it. */
@Injectable()
export class BillingReader {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly billing: BillingService,
    private readonly paystack: Paystack,
    private readonly entitlements: EntitlementService,
    private readonly planChanges: PlanChangesService,
  ) {}

  overview(caller: Caller, now = new Date()): Promise<BillingOverview> {
    return this.db.withTenant(caller, (tx) => this.read(tx, now));
  }

  private async read(tx: TenantTx, now: Date): Promise<BillingOverview> {
    const subscription = await this.billing.subscription(tx);
    const state = subscriptionState(subscription, now);
    const plan = async (versionId: string) => {
      const [row] = await tx
        .select({
          key: plans.key,
          name: plans.name,
          version: planVersions.version,
          price: planVersions.pricePerStationKobo,
        })
        .from(planVersions)
        .innerJoin(plans, eq(plans.id, planVersions.planId))
        .where(eq(planVersions.id, versionId));
      return {
        key: row!.key,
        name: row!.name,
        version: row!.version,
        pricePerStationKobo: String(row!.price),
      };
    };
    const [saved] = await tx
      .select()
      .from(billingAuthorizations)
      .where(await this.billing.savedNow());
    const bills = await tx
      .select()
      .from(billingBills)
      .where(eq(billingBills.status, 'open'))
      .orderBy(asc(billingBills.dueAt));
    const payments = await tx
      .select()
      .from(billingPayments)
      .orderBy(desc(billingPayments.startedAt))
      .limit(50);
    const invoices = await tx
      .select()
      .from(billingInvoices)
      .orderBy(desc(billingInvoices.number))
      .limit(100);
    const [coupon] = await tx
      .select()
      .from(billingCoupons)
      .where(sql`${billingCoupons.monthsLeft} > 0`);
    const next = await this.billing.nextRenewal(tx, now);
    const { entitlements } = await this.entitlements.load(tx);
    const addonRows = await tx
      .select({
        name: addons.name,
        version: addonVersions.version,
        endsAt: subscriptionAddons.endsAt,
      })
      .from(subscriptionAddons)
      .innerJoin(addonVersions, eq(addonVersions.id, subscriptionAddons.addonVersionId))
      .innerJoin(addons, eq(addons.id, addonVersions.addonId))
      .where(
        or(
          and(eq(subscriptionAddons.status, 'active'), isNull(subscriptionAddons.endsAt)),
          gt(subscriptionAddons.endsAt, now),
        ),
      );
    const overrides = await tx
      .select()
      .from(tenantOverrides)
      .where(overrideInForce(now))
      .orderBy(asc(tenantOverrides.createdAt));
    const account = await transferAccount(tx);
    const limits: BillingOverview['limits'] = [];
    for (const key of LIMIT_KEYS) {
      const allowed = entitlements.limits[key];
      const counted = key === 'stations' || key === 'users' || key === 'devices';
      limits.push({
        key,
        allowed: allowed === null ? null : String(allowed),
        used: counted ? String(await this.entitlements.usage(tx, key)) : null,
      });
    }
    return {
      support: await supportContact(tx),
      transferReady: !!account,
      suspended: subscription.suspendedAt ? { reason: subscription.suspendedReason ?? '' } : null,
      overrides: overrides.map((row) => ({
        text: overrideText(row),
        reason: row.reason,
        expiresAt: iso(row.expiresAt),
      })),
      coupon: coupon
        ? {
            code: coupon.code,
            kind: coupon.kind,
            percentBp: coupon.percentBp,
            amountKobo: coupon.amountKobo === null ? null : String(coupon.amountKobo),
            monthsLeft: coupon.monthsLeft,
          }
        : null,
      nextPayment:
        next && !subscription.suspendedAt
          ? { ...amounts(next), at: next.startsAt.toISOString() }
          : null,
      features: entitlements.features,
      limits,
      addons: addonRows.map((row) => ({ ...row, endsAt: iso(row.endsAt) })),
      plans: await this.offers(
        tx,
        ['active', 'past_due'].includes(state.status) && subscription.billingInterval
          ? subscription.planVersionId
          : null,
      ),
      change: await this.change(tx, subscription, plan),
      ready: !!(await this.paystack.mode()) && !!(await invoiceSeller(tx)),
      status: state.status,
      readOnly: state.readOnly,
      readOnlyAt: iso(state.readOnlyAt),
      graceDaysLeft: graceDaysLeft(state.status, state.readOnlyAt, now),
      trialEndsAt: iso(subscription.trialEndsAt),
      plan: await plan(subscription.planVersionId),
      interval: subscription.billingInterval as BillingInterval | null,
      stations: await this.billing.stationCount(tx),
      paidStations: subscription.paidStations,
      periodStartedAt: iso(subscription.currentPeriodStartedAt),
      periodEndsAt: iso(subscription.currentPeriodEndsAt),
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      next:
        subscription.nextPlanVersionId || subscription.nextInterval
          ? {
              plan: await plan(subscription.nextPlanVersionId ?? subscription.planVersionId),
              interval: (subscription.nextInterval ??
                subscription.billingInterval) as BillingInterval,
            }
          : null,
      vatRateBp: await vatRateNow(tx, now),
      paymentMethod: saved
        ? {
            channel: saved.channel,
            brand: saved.brand,
            last4: saved.last4,
            bank: saved.bank,
            expires: saved.expMonth && saved.expYear ? `${saved.expMonth}/${saved.expYear}` : null,
          }
        : null,
      toPay: bills.map((bill) => ({
        interval: bill.terms.interval,
        transfer: bill.byTransfer ? transferDetails(account, bill.id) : null,
        id: bill.id,
        kind: bill.kind,
        lines: bill.lines,
        netKobo: String(bill.netKobo),
        vatKobo: String(bill.vatKobo),
        totalKobo: String(bill.totalKobo),
        dueAt: bill.dueAt.toISOString(),
        processing: payments.some(
          (each) => each.billId === bill.id && each.status === 'processing',
        ),
        lastFailure:
          payments.find((each) => each.billId === bill.id && each.status === 'failed')?.failure ??
          null,
      })),
      invoices: invoices.map((invoice) => ({
        id: invoice.id,
        number: invoiceNumber(invoice.number),
        totalKobo: String(invoice.totalKobo),
        vatKobo: String(invoice.vatKobo),
        paidAt: invoice.paidAt.toISOString(),
        label: invoice.lines[0]?.label ?? '',
      })),
    };
  }

  /** BR-SUB-08: what was announced and still has to come. */
  private async change(
    tx: TenantTx,
    subscription: Awaited<ReturnType<BillingService['subscription']>>,
    plan: (versionId: string) => Promise<BillingPlan>,
  ): Promise<BillingOverview['change']> {
    const pending = await this.planChanges.pending(tx);
    if (!pending?.appliesFrom) return null;
    const at = renewalToTell(subscription, pending.appliesFrom);
    // The owner chose another plan, so this one's change no longer reaches them.
    if ((await this.planChanges.versionAt(tx, subscription, at)) !== pending.toVersionId)
      return null;
    const versions = await planVersionsById(tx);
    return {
      at: at.toISOString(),
      plan: await plan(pending.toVersionId),
      ...compareTerms(
        versions.get(pending.fromVersionId)!.terms,
        versions.get(pending.toVersionId)!.terms,
      ),
    };
  }

  /**
   * BIL-14, BR-SUB-06, BR-SUB-10: the latest version of every plan that can be chosen, and in place of its latest
   * the version the business pays for, also of a retired plan: staying is not choosing anew.
   */
  private async offers(tx: TenantTx, ownVersionId: string | null): Promise<PlanOffer[]> {
    const rows = await tx
      .selectDistinctOn([plans.displayOrder, plans.id], {
        id: planVersions.id,
        key: plans.key,
        name: plans.name,
        version: planVersions.version,
        price: planVersions.pricePerStationKobo,
      })
      .from(plans)
      .innerJoin(planVersions, eq(planVersions.planId, plans.id))
      .where(
        ownVersionId
          ? or(
              eq(planVersions.id, ownVersionId),
              and(
                eq(plans.status, 'active'),
                sql`${plans.id} <> (SELECT plan_id FROM plan_versions WHERE id = ${ownVersionId})`,
              ),
            )
          : eq(plans.status, 'active'),
      )
      .orderBy(asc(plans.displayOrder), asc(plans.id), desc(planVersions.version));
    const features = await tx.select().from(planVersionFeatures);
    const limits = await tx.select().from(planVersionLimits);
    return rows.map(({ id, price, ...plan }) => ({
      ...plan,
      pricePerStationKobo: String(price),
      features: Object.fromEntries(
        features
          .filter((row) => row.planVersionId === id)
          .map((row) => [row.featureKey, row.enabled]),
      ),
      limits: Object.fromEntries(
        limits
          .filter((row) => row.planVersionId === id)
          .map((row) => [row.limitKey, row.value === null ? null : String(row.value)]),
      ),
    }));
  }
}
