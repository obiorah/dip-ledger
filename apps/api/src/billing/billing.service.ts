import { randomBytes } from 'node:crypto';
import {
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  asc,
  billingAuthorizations,
  billingBills,
  billingCoupons,
  billingEvents,
  billingInvoiceCounter,
  billingInvoices,
  billingMandates,
  billingNotices,
  billingPayments,
  billingSchedule,
  count,
  coupons,
  desc,
  eq,
  inArray,
  isNull,
  planVersionLimits,
  planVersions,
  plans,
  sql,
  subscriptions,
  tenantOverrides,
  tenants,
  users,
  type BillLine,
  type BillTerms,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  changePrice,
  daysBetween,
  DUNNING_DAYS,
  effectiveEntitlements,
  formatNaira,
  GRACE_DAYS,
  lagosDate,
  nextChargeAt,
  nextPeriodStart,
  overrideNoticeAt,
  overrideText,
  periodEnd,
  periodPrice,
  subscriptionState,
  tenantLimit,
  withVat,
  type BillingInterval,
  type CouponDiscount,
  type PeriodPrice,
  type SubscriptionStatus,
} from '@dip-ledger/domain';
import type { BillAmounts, BillingQuote, PayOutcome, TransferDetails } from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import { EntitlementService, overrideInForce } from '../auth/entitlement.service.js';
import { logAdmin, type PlatformAdmin } from '../platform/admin-log.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import {
  Paystack,
  PaystackRefused,
  type Charge,
  type Mandate,
  type SavedAuthorization,
} from './paystack.js';
import type { Mode } from '../providers/provider-keys.js';
import { AddonsService, type AddonTerms } from './addons.service.js';
import { PlanChangesService } from './plan-changes.service.js';
import { openNote, sealNote } from './charge-note.js';
import {
  invoiceSeller,
  paymentsUnchecked,
  transferAccount,
  vatRateNow,
} from './platform-settings.js';
import { open, seal } from './secret-box.js';

// BIL-02 to BIL-07, BR-SUB-02 to BR-SUB-05, ADR 0030. We keep the dates, the amounts and the tries; Paystack only
// moves the money. Three rules hold everywhere here:
//   1. A try is committed with its reference before Paystack is called, and never while a transaction is open.
//   2. Only `settle` marks a payment, from a signed event or from asking Paystack; never from the page the
//      customer comes back to.
//   3. A try without a clear end is looked up before another is made.

const MINUTE = 60_000;
const DAY = 86_400_000;
/** A charge Paystack says it never got is given up only after this: the request may still be on its way. */
const UNKNOWN_AFTER = 5 * MINUTE;
/** A page nobody paid on. If they still do later, the money is noted (surplus or paid), never lost. */
const CHECKOUT_GIVEN_UP_AFTER = DAY;
const MANDATE_GIVEN_UP_AFTER = 7 * DAY;

/** BIL-05: days before a trial ends on which the owner is told, latest last. */
const TRIAL_NOTICE_DAYS = [7, 1] as const;

const UNDER_WAY = ['started', 'processing'];

type Bill = typeof billingBills.$inferSelect;
type Payment = typeof billingPayments.$inferSelect;
type Subscription = typeof subscriptions.$inferSelect;
type BillKind = 'subscribe' | 'renewal' | 'stations' | 'upgrade' | 'addon';
export type PayMethod = 'card' | 'direct_debit' | 'saved' | 'transfer';

export interface Caller {
  tenantId: string;
  userId: string;
}

export interface PlanChoice {
  planKey: string;
  interval: BillingInterval;
  coupon?: string;
}

interface Terms {
  plan: { id: string; versionId: string; key: string; name: string; priceKobo: bigint };
  interval: BillingInterval;
  /** BIL-13: each a price for a station on top of the plan's. */
  addons: AddonTerms[];
}

const REFERENCE = /^DL-([0-9a-f]{32})-[0-9a-f]{20}$/;
/** The tenant is in the reference, so a webhook finds its business without a look across tenants. */
const newReference = (tenantId: string) =>
  `DL-${tenantId.replaceAll('-', '')}-${randomBytes(10).toString('hex')}`;
export function tenantOfReference(reference: string): string | null {
  const hex = REFERENCE.exec(reference)?.[1];
  return hex ? hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : null;
}

const day = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
/** A period as people read it: its last day is the day before the next one starts. */
export const periodText = (from: Date, to: Date) =>
  `${day.format(from)} to ${day.format(new Date(to.getTime() - 1))}`;
/** The last day before an instant at midnight. */
const lastDay = (endsAt: Date) => day.format(new Date(endsAt.getTime() - 1));
const stationsText = (n: number) => `${n} ${n === 1 ? 'station' : 'stations'}`;

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly paystack: Paystack,
    private readonly entitlements: EntitlementService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly planChanges: PlanChangesService,
    private readonly addons: AddonsService,
  ) {}

  // ---- What the owner does

  /** BIL-02, BR-SUB-05: a plan chosen for the first time, again after a break, or in place of another. */
  async choosePlan(
    caller: Caller,
    input: PlanChoice & { method: PayMethod },
    now = new Date(),
  ): Promise<PayOutcome> {
    if (input.method === 'transfer') assertYearly(input.interval);
    await this.clearWay(caller.tenantId, input.method, now);
    const made = await this.change(caller, (tx) => this.planChange(tx, caller, input, now));
    if ('renewsAt' in made) return { next: 'at_renewal', at: made.renewsAt.toISOString() };
    if (made.status === 'paid') return { next: 'paid' };
    return this.pay(caller, made, input.method, now);
  }

  /** BIL-14: the same work as choosing the plan, taken back at the end, so the two can never differ. */
  quote(caller: Caller, input: PlanChoice, now = new Date()): Promise<BillingQuote> {
    return this.quoted(caller, (tx) => this.planChange(tx, caller, input, now), now);
  }

  /** BIL-13, BR-SUB-05: an add-on counts as soon as the rest of the period is paid. */
  async buyAddon(
    caller: Caller,
    { addonId, method }: { addonId: string; method: PayMethod },
    now = new Date(),
  ): Promise<PayOutcome> {
    await this.clearWay(caller.tenantId, method, now);
    const bill = await this.change(caller, async (tx) => {
      const { billingInterval } = await this.subscription(tx);
      if (method === 'transfer' && billingInterval) assertYearly(billingInterval);
      return this.addonBill(tx, caller, addonId, now);
    });
    return bill.status === 'paid' ? { next: 'paid' } : this.pay(caller, bill, method, now);
  }

  quoteAddon(caller: Caller, addonId: string, now = new Date()): Promise<BillingQuote> {
    return this.quoted(caller, (tx) => this.addonBill(tx, caller, addonId, now), now);
  }

  /** BR-SUB-05: an add-on is stopped at the next renewal, or goes on after all. */
  async setAddonCancelled(
    caller: Caller,
    input: { addonId: string; cancelled: boolean },
    now = new Date(),
  ): Promise<void> {
    await this.change(caller, async (tx) => {
      const subscription = await this.subscription(tx);
      await this.addons.setCancelled(tx, caller, subscription, input, now);
      // A renewal that is open has the add-on's price in it, so it is made again.
      if (!(await this.voidOpen(tx, caller.tenantId, ['renewal'], now))) throw underWay();
      await this.lookAgain(tx, caller.tenantId, now);
    });
  }

  private async quoted(
    caller: Caller,
    make: (tx: TenantTx) => Promise<Bill | { renewsAt: Date }>,
    now: Date,
  ): Promise<BillingQuote> {
    class Quoted extends Error {
      constructor(readonly quote: BillingQuote) {
        super('quoted');
      }
    }
    try {
      return await this.change(caller, async (tx) => {
        const made = await make(tx);
        if (!('renewsAt' in made))
          throw new Quoted({
            when: 'now',
            ...amounts(made),
            periodStartsAt: made.terms.periodStartsAt,
            periodEndsAt: made.terms.periodEndsAt,
          });
        const next = await this.nextRenewal(tx, now);
        if (!next) throw new Error('A plan that changes at its renewal has one');
        throw new Quoted({
          when: 'renewal',
          ...amounts(next),
          periodStartsAt: next.startsAt.toISOString(),
          periodEndsAt: next.endsAt.toISOString(),
        });
      });
    } catch (error) {
      if (error instanceof Quoted) return error.quote;
      throw error;
    }
  }

  private async planChange(
    tx: TenantTx,
    caller: Caller,
    input: PlanChoice,
    now: Date,
  ): Promise<Bill | { renewsAt: Date }> {
    const subscription = await this.subscription(tx);
    const state = subscriptionState(subscription, now);
    if (state.suspended) throw suspended();
    const current = await this.versionById(tx, subscription.planVersionId);
    // BR-SUB-08: who stays on a plan keeps the version they are on, also when it is an older or a retired one.
    const stays =
      current.key === input.planKey &&
      !!subscription.billingInterval &&
      (state.status === 'active' || state.status === 'past_due');
    const plan = !stays
      ? await this.latestVersion(tx, input.planKey)
      : state.status === 'active'
        ? current
        : await this.versionById(
            tx,
            await this.planChanges.versionAt(
              tx,
              { ...subscription, nextPlanVersionId: null },
              subscription.currentPeriodEndsAt ?? now,
            ),
          );
    const wanted: Terms = {
      plan,
      interval: input.interval,
      // BIL-13: what the business has stays, as far as it goes on the plan it chose.
      addons:
        state.status === 'active'
          ? await this.addons.running(tx, plan.id, now)
          : state.status === 'past_due'
            ? await this.addons.atRenewal(tx, plan.id, subscription.currentPeriodEndsAt ?? now)
            : await this.addons.afterBreak(tx, plan.id),
    };
    const stations = await this.stationCount(tx);
    if (input.coupon) await this.takeCoupon(tx, actor(caller), input.coupon, now);
    if (state.status !== 'active' || !subscription.billingInterval)
      return this.subscribeBill(tx, caller, subscription, wanted, stations, now);

    const sameInterval = input.interval === subscription.billingInterval;
    const samePlan = wanted.plan.versionId === current.versionId;
    if (!samePlan && wanted.plan.priceKobo > current.priceKobo)
      return this.upgradeBill(tx, caller, subscription, current, wanted, now);

    // A lower plan, or another interval: at the next renewal. Choosing the current one again undoes that.
    if (!samePlan) await this.assertFits(tx, wanted, stations);
    await tx
      .update(subscriptions)
      .set({
        nextPlanVersionId: samePlan ? null : wanted.plan.versionId,
        nextInterval: sameInterval ? null : input.interval,
        cancelAtPeriodEnd: false,
        updatedAt: now,
      })
      .where(eq(subscriptions.id, subscription.id));
    await this.audit.record(tx, actor(caller), {
      action: 'subscription.change_at_renewal',
      entityType: 'subscription',
      entityId: subscription.id,
      after: { plan: wanted.plan.name, interval: input.interval },
    });
    return { renewsAt: subscription.currentPeriodEndsAt ?? now };
  }

  /**
   * BIL-09: the business takes a coupon by its code. It counts as one redemption, once per business, and gives its
   * discount from the next bill of a whole period.
   *
   * TODO(PRD-GAP): the PRD does not say whether two coupons go together. Default: one at a time.
   */
  async takeCoupon(
    tx: TenantTx,
    by: { tenantId: string; userId: string | null; deviceId: null },
    code: string,
    now: Date,
    admin?: PlatformAdmin,
  ): Promise<void> {
    const [coupon] = await tx
      .select()
      .from(coupons)
      .where(and(eq(coupons.code, code), eq(coupons.active, true)));
    if (!coupon || (coupon.endsAt && coupon.endsAt <= now))
      throw new NotFoundException({
        code: 'COUPON_NOT_VALID',
        message: 'This coupon code is not valid.',
      });
    const taken = await tx.select().from(billingCoupons);
    const same = taken.find((each) => each.couponId === coupon.id);
    if (same && same.monthsLeft > 0) {
      // An owner may pay again with the code already theirs; an admin is told it changes nothing.
      if (admin) throw couponRefused('COUPON_IN_USE', 'This business has this coupon already.');
      return;
    }
    if (same) throw couponRefused('COUPON_USED', 'Your business has already used this coupon.');
    const inUse = taken.find((each) => each.monthsLeft > 0);
    if (inUse)
      throw couponRefused(
        'COUPON_IN_USE',
        `Your business already has the coupon ${inUse.code}. One coupon counts at a time.`,
      );
    const [counted] = await tx
      .update(coupons)
      .set({ redemptions: sql`${coupons.redemptions} + 1` })
      .where(
        and(
          eq(coupons.id, coupon.id),
          sql`(${coupons.maxRedemptions} IS NULL OR ${coupons.redemptions} < ${coupons.maxRedemptions})`,
        ),
      )
      .returning({ id: coupons.id });
    if (!counted) throw couponRefused('COUPON_USED_UP', 'This coupon has been used up.');
    const [mine] = await tx
      .insert(billingCoupons)
      .values({
        tenantId: by.tenantId,
        couponId: coupon.id,
        code: coupon.code,
        kind: coupon.kind,
        percentBp: coupon.percentBp,
        amountKobo: coupon.amountKobo,
        monthsLeft: coupon.months,
        appliedBy: by.userId,
        appliedAt: now,
      })
      .returning({ id: billingCoupons.id });
    await this.audit.record(tx, by, {
      action: 'billing.coupon',
      entityType: 'billing_coupon',
      entityId: mine!.id,
      after: {
        code: coupon.code,
        months: coupon.months,
        ...(admin ? { platformAdmin: admin.email } : {}),
      },
    });
  }

  /** Pays what is open: a renewal that failed, or stations added since. */
  async payOpen(caller: Caller, method: PayMethod, now = new Date()): Promise<PayOutcome> {
    await this.clearWay(caller.tenantId, method, now);
    const bill = await this.db.withTenant(caller, async (tx) => {
      if ((await this.subscription(tx)).suspendedAt) throw suspended();
      const [found] = await tx
        .select()
        .from(billingBills)
        .where(eq(billingBills.status, 'open'))
        .orderBy(asc(billingBills.dueAt))
        .limit(1);
      return found;
    });
    if (!bill)
      throw new NotFoundException({ code: 'NOTHING_TO_PAY', message: 'There is nothing to pay.' });
    return this.pay(caller, bill, method, now);
  }

  /** The owner stops it: it runs to the end of what was paid for (BR-SUB-05), or is taken back before then. */
  async setCancelled(caller: Caller, cancelled: boolean, now = new Date()): Promise<void> {
    await this.change(caller, async (tx) => {
      const subscription = await this.subscription(tx);
      if (!subscription.billingInterval)
        throw new ConflictException({
          code: 'NO_PAID_PLAN',
          message: 'There is no paid plan to cancel.',
        });
      await tx
        .update(subscriptions)
        .set({ cancelAtPeriodEnd: cancelled, updatedAt: now })
        .where(eq(subscriptions.id, subscription.id));
      await this.audit.record(tx, actor(caller), {
        action: cancelled ? 'subscription.cancel' : 'subscription.resume',
        entityType: 'subscription',
        entityId: subscription.id,
      });
      await this.lookAgain(tx, caller.tenantId, now);
    });
  }

  /** Forgets the saved card or bank account, here and at Paystack. */
  async removeAuthorization(caller: Caller, now = new Date()): Promise<void> {
    const gone = await this.change(caller, async (tx) => {
      const [removed] = await tx
        .update(billingAuthorizations)
        .set({ active: false, removedAt: now })
        .where(await this.savedNow())
        .returning();
      if (!removed) return null;
      await this.audit.record(tx, actor(caller), {
        action: 'billing.authorization_remove',
        entityType: 'billing_authorization',
        entityId: removed.id,
        before: { channel: removed.channel, last4: removed.last4 },
      });
      return { mode: removed.mode, code: open(removed.codeEncrypted, caller.tenantId) };
    });
    if (!gone) return;
    // We never charge it again whatever Paystack answers; a refusal there is for us to look at.
    await this.paystack
      .deactivate(gone.mode, gone.code)
      .catch((error: Error) => this.logger.error(`Deactivating at Paystack: ${error.message}`));
  }

  /** The customer is back from Paystack's page. What that page says is not believed: Paystack is asked. */
  async returned(caller: Caller, now = new Date()): Promise<{ paid: boolean }> {
    await this.lookUp(caller.tenantId, now);
    await this.lookUpMandates(caller.tenantId, now);
    await this.chargeDue(caller.tenantId, now);
    return this.db.withTenant(caller, async (tx) => {
      const [row] = await tx
        .select({ n: count() })
        .from(billingBills)
        .where(eq(billingBills.status, 'open'));
      return { paid: row?.n === 0 };
    });
  }

  /** The saved card or account in use. ADR 0032: only one made in the mode of the key in use. */
  async savedNow() {
    const mode = await this.paystack.mode();
    return and(
      eq(billingAuthorizations.active, true),
      mode ? eq(billingAuthorizations.mode, mode) : sql`false`,
    );
  }

  // ---- Collecting a bill

  private async pay(caller: Caller, bill: Bill, method: PayMethod, now: Date): Promise<PayOutcome> {
    if (method === 'transfer') return this.payByTransfer(caller, bill);
    if (await this.unchecked(caller.tenantId)) throw notYet();
    const mode = await this.paystack.mode();
    if (!mode) throw notSetUp();
    if (method === 'saved') return this.chargeSaved(caller.tenantId, bill.id, now);
    const email = await this.emailOf(caller);
    const callbackUrl = `${process.env.APP_URL ?? ''}/billing/return`;
    if (method === 'direct_debit') {
      const mandate = await this.paystack.startMandate({ mode, email, callbackUrl });
      await this.change(caller, async (tx) => {
        await tx
          .update(billingMandates)
          .set({ status: 'failed', settledAt: now })
          .where(eq(billingMandates.status, 'pending'));
        await tx.insert(billingMandates).values({
          mode,
          tenantId: caller.tenantId,
          reference: mandate.reference,
          billId: bill.id,
          email,
          startedAt: now,
        });
        await this.lookAgain(tx, caller.tenantId, now);
      });
      return { next: 'redirect', url: mandate.url };
    }

    const payment = await this.start(caller.tenantId, bill.id, 'checkout', mode, null, now);
    if (!payment) return { next: 'processing' };
    if (payment.checkoutUrl) return { next: 'redirect', url: payment.checkoutUrl };
    try {
      const url = await this.paystack.checkout({
        mode,
        email,
        amountKobo: payment.amountKobo,
        reference: payment.reference,
        callbackUrl,
        note: noteFor(payment, bill),
      });
      await this.change(caller, (tx) =>
        tx
          .update(billingPayments)
          .set({ checkoutUrl: url })
          .where(eq(billingPayments.id, payment.id)),
      );
      return { next: 'redirect', url };
    } catch (error) {
      // Nobody was given a page to pay on, so nobody can have paid: this try is over.
      await this.change(caller, (tx) =>
        tx
          .update(billingPayments)
          .set({
            status: 'failed',
            failure: 'The payment page could not be opened',
            settledAt: now,
          })
          .where(
            and(eq(billingPayments.id, payment.id), inArray(billingPayments.status, UNDER_WAY)),
          ),
      );
      this.logger.warn(`Paystack checkout: ${(error as Error).message}`);
      throw new HttpException(
        {
          code: 'PAYMENT_PAGE_UNAVAILABLE',
          message: 'The payment page could not be opened. Nothing was charged. Try again.',
        },
        HttpStatus.BAD_GATEWAY,
      );
    }
  }

  /** BIL-03: the owner sends the money; the platform admin says when it came (transferReceived). */
  private async payByTransfer(caller: Caller, bill: Bill): Promise<PayOutcome> {
    assertYearly(bill.terms.interval);
    return this.change(caller, async (tx) => {
      const account = await transferAccount(tx);
      if (!account)
        throw new ConflictException({
          code: 'TRANSFER_NOT_SET_UP',
          message: 'Bank transfer is not open yet. Pay with a card, or try again later.',
        });
      await tx
        .update(billingBills)
        .set({ byTransfer: true })
        .where(and(eq(billingBills.id, bill.id), eq(billingBills.status, 'open')));
      await this.audit.record(tx, actor(caller), {
        action: 'billing.transfer_chosen',
        entityType: 'billing_bill',
        entityId: bill.id,
        after: { totalKobo: String(bill.totalKobo) },
      });
      return {
        next: 'transfer',
        totalKobo: String(bill.totalKobo),
        details: { ...account, reference: transferReference(bill.id) },
      };
    });
  }

  /**
   * BIL-03, ADM-04: the platform admin has seen the money on the bank statement. The whole amount, or nothing. A
   * period that should have started by now starts today if the business could not use it (nextPeriodStart).
   */
  async transferReceived(
    tenantId: string,
    billId: string,
    received: { amountKobo: bigint; by: PlatformAdmin; bankReference: string },
    now = new Date(),
  ): Promise<void> {
    await this.change({ tenantId, userId: null }, async (tx) => {
      const [asked] = await tx.select().from(billingBills).where(eq(billingBills.id, billId));
      if (!asked) throw new NotFoundException({ code: 'BILL_NOT_FOUND' });
      if (asked.status !== 'open' || !asked.byTransfer)
        throw new ConflictException({
          code: 'BILL_NOT_WAITING',
          message: 'This bill no longer waits for a transfer.',
        });
      if (received.amountKobo !== asked.totalKobo)
        throw new ConflictException({
          code: 'WRONG_AMOUNT',
          message: `The bill is ₦${formatNaira(asked.totalKobo)}. Only the whole amount pays it.`,
        });
      const tries = await tx
        .select()
        .from(billingPayments)
        .where(and(eq(billingPayments.billId, billId), inArray(billingPayments.status, UNDER_WAY)));
      if (tries.some((each) => each.status === 'processing' || !each.checkoutUrl)) throw underWay();
      for (const each of tries) await this.endTry(tx, each.id, 'Paid by bank transfer.', now);

      const bill = await this.startingNow(tx, asked, now);
      const [payment] = await tx
        .insert(billingPayments)
        .values({
          tenantId,
          billId: bill.id,
          reference: newReference(tenantId),
          method: 'transfer',
          status: 'succeeded',
          channel: 'bank_transfer',
          amountKobo: bill.totalKobo,
          startedAt: now,
          settledAt: now,
        })
        .returning({ id: billingPayments.id });
      await this.audit.record(tx, system(tenantId), {
        action: 'billing.transfer_received',
        entityType: 'billing_payment',
        entityId: payment!.id,
        after: {
          amountKobo: String(bill.totalKobo),
          bankReference: received.bankReference,
          platformAdmin: received.by.email,
        },
      });
      await logAdmin(tx, received.by, {
        action: 'tenant.transfer_received',
        tenantId,
        entityType: 'billing_bill',
        entityId: bill.id,
        after: { amountKobo: String(bill.totalKobo), bankReference: received.bankReference },
      });
      await this.markPaid(tx, tenantId, bill, payment!.id, now);
    });
  }

  /** What a bill says never changes, so one for a period that moved on is replaced by a copy that starts later. */
  private async startingNow(tx: TenantTx, bill: Bill, now: Date): Promise<Bill> {
    if (bill.kind !== 'subscribe') return bill;
    const was = {
      startsAt: new Date(bill.terms.periodStartsAt),
      endsAt: new Date(bill.terms.periodEndsAt),
    };
    const startsAt = nextPeriodStart(await this.subscription(tx), now);
    if (startsAt <= was.startsAt) return bill;
    const endsAt = periodEnd(startsAt, bill.terms.interval, Number(lagosDate(startsAt).slice(8)));
    const words = periodText(was.startsAt, was.endsAt);
    await tx.update(billingBills).set({ status: 'void' }).where(eq(billingBills.id, bill.id));
    const [copy] = await tx
      .insert(billingBills)
      .values({
        ...bill,
        id: undefined,
        createdAt: undefined,
        terms: {
          ...bill.terms,
          periodStartsAt: startsAt.toISOString(),
          periodEndsAt: endsAt.toISOString(),
        },
        lines: bill.lines.map((line) => ({
          ...line,
          label: line.label.replace(words, periodText(startsAt, endsAt)),
        })),
      })
      .returning();
    return copy!;
  }

  /**
   * Takes the one place a bill has for a try under way (billing_payments_one_under_way), or returns null when
   * another worker or request has it. A page already opened for this bill is used again.
   */
  private start(
    tenantId: string,
    billId: string,
    method: 'checkout' | 'authorization',
    mode: Mode,
    authorizationId: string | null,
    now: Date,
  ): Promise<Payment | null> {
    return this.change({ tenantId, userId: null }, async (tx) => {
      const [bill] = await tx.select().from(billingBills).where(eq(billingBills.id, billId));
      if (!bill || bill.status !== 'open') return null;
      const [current] = await tx
        .select()
        .from(billingPayments)
        .where(and(eq(billingPayments.billId, billId), inArray(billingPayments.status, UNDER_WAY)));
      if (current)
        return method === 'checkout' &&
          current.mode === mode &&
          current.status === 'started' &&
          current.checkoutUrl
          ? current
          : null;
      const [payment] = await tx
        .insert(billingPayments)
        .values({
          tenantId,
          billId,
          method,
          mode,
          authorizationId,
          reference: newReference(tenantId),
          amountKobo: bill.totalKobo,
          startedAt: now,
        })
        .returning();
      await this.lookAgain(tx, tenantId, new Date(now.getTime() + MINUTE));
      return payment!;
    });
  }

  private async chargeSaved(tenantId: string, billId: string, now: Date): Promise<PayOutcome> {
    const saved = await this.db.withTenant({ tenantId, userId: null }, async (tx) => {
      const [row] = await tx
        .select()
        .from(billingAuthorizations)
        .where(await this.savedNow());
      return row;
    });
    if (!saved)
      throw new ConflictException({
        code: 'NO_SAVED_CARD',
        message: 'There is no saved card or bank account. Pay with a card instead.',
      });
    const payment = await this.start(tenantId, billId, 'authorization', saved.mode, saved.id, now);
    if (!payment) return { next: 'processing' };
    const bill = await this.db.withTenant({ tenantId, userId: null }, async (tx) => {
      const [row] = await tx.select().from(billingBills).where(eq(billingBills.id, billId));
      return row!;
    });
    let charge: Charge;
    try {
      charge = await this.paystack.charge({
        mode: saved.mode,
        email: saved.email,
        amountKobo: payment.amountKobo,
        reference: payment.reference,
        code: open(saved.codeEncrypted, tenantId),
        note: noteFor(payment, bill),
      });
    } catch (error) {
      // Refused or unclear: either way it stays under way until Paystack, asked, says what became of it.
      this.logger.warn(`Paystack charge ${payment.reference}: ${(error as Error).message}`);
      if (error instanceof PaystackRefused) await this.note(tenantId, payment.id, error.message);
      return { next: 'processing' };
    }
    return this.settle(tenantId, payment.reference, charge, now);
  }

  private note(tenantId: string, paymentId: string, failure: string): Promise<unknown> {
    return this.change({ tenantId, userId: null }, (tx) =>
      tx
        .update(billingPayments)
        .set({ failure: failure.slice(0, 300) })
        .where(eq(billingPayments.id, paymentId)),
    );
  }

  /** BIL-04: a signed event. Handled once; the record of it and what it changes are one transaction. */
  async handleEvent(
    event: { name: string; id: string; charge: Charge; mode: Mode },
    now = new Date(),
  ) {
    const tenantId = tenantOfReference(event.charge.reference);
    if (!tenantId) return;
    await this.change({ tenantId, userId: null }, async (tx) => {
      const [known] = await tx.select({ id: tenants.id }).from(tenants);
      if (!known) return;
      // ADR 0032: a test key says nothing about real money, nor a live one about a test.
      const [payment] = await tx
        .select({ mode: billingPayments.mode })
        .from(billingPayments)
        .where(eq(billingPayments.reference, event.charge.reference));
      if (payment && payment.mode !== event.mode) {
        this.logger.error(`An event for ${event.charge.reference} came from the other mode.`);
        return;
      }
      const [fresh] = await tx
        .insert(billingEvents)
        .values({
          tenantId,
          eventKey: `${event.name}:${event.id}`.slice(0, 200),
          reference: event.charge.reference,
          receivedAt: now,
        })
        .onConflictDoNothing()
        .returning({ id: billingEvents.id });
      if (fresh) await this.settleIn(tx, tenantId, event.charge.reference, event.charge, now);
    });
  }

  private settle(
    tenantId: string,
    reference: string,
    charge: Charge,
    now: Date,
  ): Promise<PayOutcome> {
    return this.change({ tenantId, userId: null }, (tx) =>
      this.settleIn(tx, tenantId, reference, charge, now),
    );
  }

  /**
   * What Paystack says became of a payment, in whatever order it says it: a success is final, and a late one
   * still counts after a failure.
   */
  private async settleIn(
    tx: TenantTx,
    tenantId: string,
    reference: string,
    charge: Charge,
    now: Date,
  ): Promise<PayOutcome> {
    const [known] = await tx
      .select()
      .from(billingPayments)
      .where(eq(billingPayments.reference, reference));
    const payment = known ?? (await this.putBack(tx, tenantId, charge, now));
    if (!payment || charge.reference !== reference)
      return { next: 'failed', reason: 'This payment is not known.' };
    if (payment.status === 'succeeded') return { next: 'paid' };
    if (payment.status === 'mismatch') return { next: 'failed', reason: MISMATCH };
    if (charge.mode && charge.mode !== payment.mode) {
      this.logger.error(`Paystack says ${reference} is a ${charge.mode} payment; ours is not.`);
      return { next: 'failed', reason: 'This payment is not known.' };
    }
    // ADR 0032: once payments are real, a test one that was still open pays for nothing.
    if (payment.mode === 'test' && (await this.paystack.mode({ fresh: true })) === 'live') {
      await this.endTry(tx, payment.id, TEST_PAYMENT, now);
      return { next: 'failed', reason: TEST_PAYMENT };
    }
    const update = (set: Partial<Payment>) =>
      tx
        .update(billingPayments)
        .set({ checkedAt: now, ...set })
        .where(eq(billingPayments.id, payment.id));

    if (charge.status === 'processing' || charge.status === 'abandoned') {
      // An "abandoned" page can still be paid on, and news that is late never reopens an ended try.
      if (UNDER_WAY.includes(payment.status))
        await update(charge.status === 'processing' ? { status: 'processing' } : {});
      return { next: 'processing' };
    }
    if (charge.status === 'failed' || charge.status === 'reversed') {
      const reason = charge.message ?? 'The payment did not go through.';
      if (UNDER_WAY.includes(payment.status)) {
        await update({
          status: 'failed',
          failure: reason.slice(0, 300),
          channel: charge.channel,
          settledAt: now,
        });
        await this.lookAgain(tx, tenantId, now);
      }
      return { next: 'failed', reason };
    }

    // BIL-04: a wrong amount or currency is never "paid".
    if (charge.amountKobo !== payment.amountKobo || charge.currency !== 'NGN') {
      await update({
        status: 'mismatch',
        channel: charge.channel,
        failure: `Paystack took ${charge.currency} ${formatNaira(charge.amountKobo)} where ${formatNaira(payment.amountKobo)} was asked`,
        settledAt: now,
      });
      await this.audit.record(tx, system(tenantId), {
        action: 'billing.payment_mismatch',
        entityType: 'billing_payment',
        entityId: payment.id,
        after: {
          reference,
          asked: String(payment.amountKobo),
          took: String(charge.amountKobo),
          currency: charge.currency,
        },
      });
      this.logger.error(`Payment ${reference} does not match what was asked.`);
      return { next: 'failed', reason: MISMATCH };
    }

    const [bill] = await tx.select().from(billingBills).where(eq(billingBills.id, payment.billId));
    const surplus = bill!.status !== 'open';
    await update({
      status: 'succeeded',
      channel: charge.channel,
      failure: null,
      surplus,
      settledAt: now,
    });
    await this.audit.record(tx, system(tenantId), {
      action: surplus ? 'billing.payment_surplus' : 'billing.payment',
      entityType: 'billing_payment',
      entityId: payment.id,
      after: { reference, amountKobo: String(payment.amountKobo), channel: charge.channel },
    });
    if (charge.authorization?.reusable && charge.email)
      await this.keepAuthorization(
        tx,
        tenantId,
        payment.mode!,
        charge.authorization,
        charge.email,
        now,
      );
    if (surplus) {
      // TODO(PRD-GAP): a second payment for something already paid or no longer wanted. It is kept and shown to
      // the platform admin, who gives it back; nothing is refunded by itself.
      this.logger.error(`Payment ${reference} came in for a bill that is ${bill!.status}.`);
      return { next: 'paid' };
    }
    await this.markPaid(tx, tenantId, bill!, payment.id, now);
    return { next: 'paid' };
  }

  /**
   * NFR-11: a payment that Paystack took and the database does not know, because a backup was put back to a moment
   * before it. What was paid for comes back with it (charge-note.ts). Null when there is no such note.
   */
  private async putBack(
    tx: TenantTx,
    tenantId: string,
    charge: Charge,
    now: Date,
  ): Promise<Payment | null> {
    if (!['success', 'processing'].includes(charge.status) || !charge.mode) return null;
    const note = openNote(charge.note, charge.reference, tenantId);
    if (!note) return null;
    const { terms, lines, vatRateBp } = note.bill;
    const kind = note.bill.kind as BillKind;
    let [bill] = await tx.select().from(billingBills).where(eq(billingBills.id, note.bill.id));
    if (!bill) {
      const subscription = await this.subscription(tx);
      const had = await this.alreadyHas(tx, subscription, kind, terms);
      // The one that stands in its place was for the same thing.
      if (!had && !(await this.voidOpen(tx, tenantId, [kind], now))) throw underWay();
      [bill] = await tx
        .insert(billingBills)
        .values({
          id: note.bill.id,
          tenantId,
          subscriptionId: subscription.id,
          kind,
          // Paid for again in the meantime: this money goes back (surplus).
          status: had ? 'void' : 'open',
          terms,
          lines,
          netKobo: BigInt(note.bill.netKobo),
          vatRateBp,
          vatKobo: BigInt(note.bill.vatKobo),
          totalKobo: BigInt(note.bill.totalKobo),
          dueAt: new Date(note.bill.dueAt),
        })
        .returning();
    }
    const tries = await tx
      .select()
      .from(billingPayments)
      .where(and(eq(billingPayments.billId, bill!.id), inArray(billingPayments.status, UNDER_WAY)));
    if (tries.some((each) => !each.checkoutUrl)) throw underWay();
    for (const each of tries) await this.endTry(tx, each.id, 'Paid another way.', now);
    const [payment] = await tx
      .insert(billingPayments)
      .values({
        tenantId,
        billId: bill!.id,
        method: note.method,
        mode: charge.mode,
        reference: charge.reference,
        amountKobo: BigInt(note.bill.totalKobo),
        startedAt: charge.at ?? now,
      })
      .returning();
    await this.audit.record(tx, system(tenantId), {
      action: 'billing.payment_put_back',
      entityType: 'billing_payment',
      entityId: payment!.id,
      after: { reference: charge.reference, billId: bill!.id, kind },
    });
    return payment!;
  }

  /** Whether the business has what a bill is for, so that paying it again would buy nothing. */
  private async alreadyHas(
    tx: TenantTx,
    subscription: Subscription,
    kind: BillKind,
    terms: BillTerms,
  ): Promise<boolean> {
    const endsAt = subscription.currentPeriodEndsAt?.getTime() ?? 0;
    const termsEnd = new Date(terms.periodEndsAt).getTime();
    if (kind === 'subscribe' || kind === 'renewal') return endsAt >= termsEnd;
    if (endsAt !== termsEnd) return true;
    const stations = (subscription.paidStations ?? 0) >= terms.stations;
    if (kind === 'stations') return stations;
    if (kind === 'upgrade') return stations && subscription.planVersionId === terms.planVersionId;
    const paid = await tx
      .select({ terms: billingBills.terms })
      .from(billingBills)
      .where(and(eq(billingBills.status, 'paid'), eq(billingBills.kind, 'addon')));
    const ids = (of: BillTerms) => (of.addons ?? []).map((each) => each.addonId).sort();
    return paid.some(
      (each) =>
        each.terms.periodEndsAt === terms.periodEndsAt &&
        ids(each.terms).join() === ids(terms).join(),
    );
  }

  /**
   * NFR-11: one payment that Paystack names after a backup was put back. `unclear` when money was or may have been
   * taken and it cannot be booked here: then the saved card is forgotten, so that nobody is charged twice by
   * itself, and a person looks at it.
   */
  async takeIn(charge: Charge, now = new Date()): Promise<'known' | 'booked' | 'left' | 'unclear'> {
    const tenantId = tenantOfReference(charge.reference);
    if (!tenantId) return 'left';
    const found = await this.db.withTenant({ tenantId, userId: null }, async (tx) => {
      const [tenant] = await tx.select({ id: tenants.id }).from(tenants);
      const [payment] = await tx
        .select({ id: billingPayments.id })
        .from(billingPayments)
        .where(eq(billingPayments.reference, charge.reference));
      return { tenant, payment };
    });
    const taken = charge.status === 'success' || charge.status === 'processing';
    if (!found.tenant) return taken ? 'unclear' : 'left';
    const at = charge.at && charge.at < now ? charge.at : now;
    if (found.payment) {
      await this.settle(tenantId, charge.reference, charge, at);
      return 'known';
    }
    // One that failed, or a page nobody paid on, took nothing. Should it still be paid, the webhook books it.
    if (!taken) return 'left';
    try {
      const booked = await this.change({ tenantId, userId: null }, async (tx) => {
        await this.settleIn(tx, tenantId, charge.reference, charge, at);
        const [row] = await tx
          .select({ id: billingPayments.id })
          .from(billingPayments)
          .where(eq(billingPayments.reference, charge.reference));
        return !!row;
      });
      if (booked) return 'booked';
    } catch (error) {
      this.logger.error(`Payment ${charge.reference} not booked: ${(error as Error).message}`);
    }
    await this.change({ tenantId, userId: null }, async (tx) => {
      const cards = await tx
        .update(billingAuthorizations)
        .set({ active: false, removedAt: now })
        .where(eq(billingAuthorizations.active, true))
        .returning({ id: billingAuthorizations.id });
      await this.audit.record(tx, system(tenantId), {
        action: 'billing.payment_unclear',
        entityType: 'billing_payment',
        entityId: tenantId,
        after: {
          reference: charge.reference,
          amountKobo: String(charge.amountKobo),
          cardsForgotten: cards.length,
        },
      });
    });
    return 'unclear';
  }

  private unchecked(tenantId: string): Promise<boolean> {
    return this.db.withTenant(
      { tenantId, userId: null },
      async (tx) => (await paymentsUnchecked(tx)) !== null,
    );
  }

  private async keepAuthorization(
    tx: TenantTx,
    tenantId: string,
    mode: Mode,
    authorization: SavedAuthorization,
    email: string,
    now: Date,
  ): Promise<void> {
    const [current] = await tx
      .select()
      .from(billingAuthorizations)
      .where(and(eq(billingAuthorizations.active, true), eq(billingAuthorizations.mode, mode)));
    if (current && open(current.codeEncrypted, tenantId) === authorization.code) return;
    if (current)
      await tx
        .update(billingAuthorizations)
        .set({ active: false, removedAt: now })
        .where(eq(billingAuthorizations.id, current.id));
    await tx.insert(billingAuthorizations).values({
      mode,
      tenantId,
      codeEncrypted: seal(authorization.code, tenantId),
      email,
      channel: authorization.channel,
      brand: authorization.brand,
      last4: authorization.last4,
      expMonth: authorization.expMonth,
      expYear: authorization.expYear,
      bank: authorization.bank,
    });
  }

  /** BIL-07: the bill is paid, the subscription gets what it bought, and the invoice gets the next number. */
  async markPaid(
    tx: TenantTx,
    tenantId: string,
    bill: Bill,
    paymentId: string | null,
    now: Date,
  ): Promise<void> {
    await tx
      .update(billingBills)
      .set({ status: 'paid', paidAt: now })
      .where(eq(billingBills.id, bill.id));
    await this.applyTerms(tx, tenantId, bill, now);

    const seller = await invoiceSeller(tx);
    if (!seller) throw notSetUp();
    const [buyer] = await tx
      .select({
        name: tenants.name,
        address: tenants.address,
        tin: tenants.tin,
        rcNumber: tenants.rcNumber,
      })
      .from(tenants);
    const [next] = await tx
      .update(billingInvoiceCounter)
      .set({ lastNumber: sql`${billingInvoiceCounter.lastNumber} + 1` })
      .returning({ number: billingInvoiceCounter.lastNumber });
    const [invoice] = await tx
      .insert(billingInvoices)
      .values({
        tenantId,
        number: next!.number,
        billId: bill.id,
        paymentId,
        seller,
        buyer: buyer!,
        lines: bill.lines,
        netKobo: bill.netKobo,
        vatRateBp: bill.vatRateBp,
        vatKobo: bill.vatKobo,
        totalKobo: bill.totalKobo,
        periodStartsAt: new Date(bill.terms.periodStartsAt),
        periodEndsAt: new Date(bill.terms.periodEndsAt),
        paidAt: now,
      })
      .returning({ id: billingInvoices.id });
    await tx.insert(billingNotices).values({
      tenantId,
      noticeKey: `invoice:${invoice!.id}`,
      kind: 'invoice',
      invoiceId: invoice!.id,
    });
    await this.lookAgain(tx, tenantId, now);
  }

  private async applyTerms(
    tx: TenantTx,
    tenantId: string,
    { id, kind, terms }: Bill,
    now: Date,
  ): Promise<void> {
    const before = await this.subscription(tx);
    const periodEndsAt = new Date(terms.periodEndsAt);
    const set: Partial<Subscription> = { updatedAt: now };
    if (kind === 'subscribe' || kind === 'renewal') {
      const startsAt = new Date(terms.periodStartsAt);
      Object.assign(set, {
        planVersionId: terms.planVersionId,
        billingInterval: terms.interval,
        paidStations: terms.stations,
        currentPeriodStartedAt: startsAt,
        currentPeriodEndsAt: periodEndsAt,
        status: 'active',
        nextPlanVersionId: null,
        nextInterval: null,
        cancelAtPeriodEnd: false,
        ...(kind === 'subscribe' ? { anchorDay: Number(lagosDate(startsAt).slice(8)) } : {}),
      });
    } else if (before.currentPeriodEndsAt?.getTime() === periodEndsAt.getTime()) {
      // A change inside a period counts only while that period runs.
      set.paidStations = Math.max(before.paidStations ?? 0, terms.stations);
      if (kind === 'upgrade')
        Object.assign(set, {
          planVersionId: terms.planVersionId,
          nextPlanVersionId: null,
          nextInterval: terms.interval === before.billingInterval ? null : terms.interval,
          cancelAtPeriodEnd: false,
        });
      if (kind === 'upgrade' || kind === 'addon') {
        await this.addons.paid(tx, tenantId, before.id, kind, terms, now);
        // Stations added and not paid for yet go on at the new price.
        await this.voidOpen(tx, tenantId, ['stations'], now);
      }
    }
    await tx.update(subscriptions).set(set).where(eq(subscriptions.id, before.id));
    if (set.planVersionId) await this.planChanges.settled(tx, set.planVersionId, now);
    if (kind === 'subscribe' || kind === 'renewal') {
      await this.addons.paid(tx, tenantId, before.id, 'period', terms, now);
      await tx
        .update(billingCoupons)
        .set({ monthsInPeriod: 0 })
        .where(sql`${billingCoupons.monthsInPeriod} > 0`);
      if (terms.coupon)
        await tx
          .update(billingCoupons)
          .set({
            monthsLeft: sql`greatest(0, ${billingCoupons.monthsLeft} - ${terms.coupon.months})`,
            monthsInPeriod: terms.coupon.months,
          })
          .where(eq(billingCoupons.id, terms.coupon.id));
    }
    await this.audit.record(tx, system(tenantId), {
      action: 'subscription.paid',
      entityType: 'subscription',
      entityId: before.id,
      before: { status: before.status, periodEndsAt: before.currentPeriodEndsAt },
      after: { kind, billId: id, ...terms },
    });
  }

  // ---- What the worker does

  /** BIL-04, BIL-05: everything that is due for one business now. Safe to run at any time, twice, or together. */
  async run(tenantId: string, now = new Date()): Promise<void> {
    // NFR-11: what was paid is not known yet, so nobody is charged, reminded or made read-only.
    if (await this.unchecked(tenantId)) return;
    const mode = await this.paystack.mode();
    if (mode) {
      await this.lookUp(tenantId, now);
      await this.lookUpMandates(tenantId, now);
    }
    // ADM-04: while it is suspended nothing renews, nothing is charged and nobody is asked to pay.
    if (!(await this.isSuspended(tenantId))) {
      await this.change({ tenantId, userId: null }, async (tx) => {
        // ADM-05, ADM-10: new versions first, so that a renewal is made at the price that now counts.
        const plan = await this.planChanges.takeUp(tx, tenantId, now);
        if ((await this.takeUpAddons(tx, tenantId, now)) || plan)
          await this.voidOpen(tx, tenantId, ['renewal', 'stations'], now);
        await this.advance(tx, tenantId, now);
      });
      if (mode) await this.chargeDue(tenantId, now);
      await this.change({ tenantId, userId: null }, (tx) => this.tell(tx, tenantId, now));
    }
    await this.db.withTenant({ tenantId, userId: null }, (tx) => this.plan(tx, tenantId, now));
    this.notifications.announce(tenantId);
  }

  private async takeUpAddons(tx: TenantTx, tenantId: string, now: Date): Promise<boolean> {
    const { planVersionId } = await this.subscription(tx);
    const { id } = await this.versionById(tx, planVersionId);
    return this.addons.takeUp(tx, tenantId, id, now);
  }

  private async isSuspended(tenantId: string): Promise<boolean> {
    const [row] = await this.db.withTenant({ tenantId, userId: null }, (tx) =>
      tx.select({ at: subscriptions.suspendedAt }).from(subscriptions),
    );
    return !!row?.at;
  }

  /**
   * BIL-05: tells the owners, once each: a renewal not paid on days 0, 3 and 6, read-only, and a trial's end.
   *
   * TODO(PRD-GAP): the PRD gives no days for the end of a trial. Default: 7 days and 1 day before.
   */
  private async tell(tx: TenantTx, tenantId: string, now: Date): Promise<void> {
    const [subscription] = await tx.select().from(subscriptions);
    if (!subscription) return;
    const { status, readOnlyAt } = subscriptionState(subscription, now);
    const raise = async (
      type: 'trial_ending' | 'plan_payment_failed' | 'plan_read_only' | 'plan_extra_ending',
      dedupeKey: string,
      params: Record<string, string> = {},
    ) =>
      this.notifications.raise(tx, {
        tenantId,
        stationId: null,
        type,
        entityType: 'subscription',
        entityId: subscription.id,
        dedupeKey,
        params,
        to: await this.notifications.owners(tx),
      });
    for (const override of await this.endingOverrides(tx, now))
      if (overrideNoticeAt(override) <= now)
        await raise(
          'plan_extra_ending',
          `override:${override.id}:${override.expiresAt.toISOString()}`,
          // It ends at midnight, so the day before is the last one it works.
          { extra: overrideText(override), onDay: lastDay(override.expiresAt) },
        );
    const ended = subscription.currentPeriodEndsAt ?? subscription.trialEndsAt;
    if (status === 'trialing' && readOnlyAt) {
      const daysLeft = Math.max(1, daysBetween(now, readOnlyAt));
      const step = [...TRIAL_NOTICE_DAYS].reverse().find((days) => daysLeft <= days);
      if (step)
        await raise('trial_ending', `trial:${readOnlyAt.toISOString()}:${step}`, {
          onDay: day.format(readOnlyAt),
          daysLeft: String(daysLeft),
        });
    } else if (status === 'past_due' && ended && readOnlyAt && !subscription.cancelAtPeriodEnd) {
      const late = Math.floor((now.getTime() - ended.getTime()) / DAY);
      const step = [...DUNNING_DAYS].reverse().find((days) => late >= days);
      const [bill] = await tx
        .select()
        .from(billingBills)
        .where(and(eq(billingBills.status, 'open'), eq(billingBills.kind, 'renewal')));
      if (!bill) return;
      const tries = await tx
        .select()
        .from(billingPayments)
        .where(eq(billingPayments.billId, bill.id))
        .orderBy(desc(billingPayments.startedAt));
      // It may still go through: nobody is told it failed before it has.
      if (tries.some((each) => UNDER_WAY.includes(each.status) && each.method === 'authorization'))
        return;
      const failure = tries.find((each) => each.status === 'failed')?.failure;
      await raise('plan_payment_failed', `renewal:${ended.toISOString()}:${step}`, {
        onDay: day.format(readOnlyAt),
        daysLeft: String(Math.max(1, daysBetween(now, readOnlyAt))),
        ...(failure ? { failure } : {}),
      });
    } else if (status === 'read_only' && ended)
      await raise('plan_read_only', `read_only:${ended.toISOString()}`);
  }

  /** ADM-11: the overrides in force that have an end. */
  private async endingOverrides(tx: TenantTx, now: Date) {
    const rows = await tx.select().from(tenantOverrides).where(overrideInForce(now));
    return rows.flatMap((row) => (row.expiresAt ? [{ ...row, expiresAt: row.expiresAt }] : []));
  }

  /** Asks Paystack about every try under way. */
  private async lookUp(tenantId: string, now: Date): Promise<void> {
    const underWay = await this.db.withTenant({ tenantId, userId: null }, (tx) =>
      tx.select().from(billingPayments).where(inArray(billingPayments.status, UNDER_WAY)),
    );
    const current = await this.paystack.mode();
    for (const payment of underWay) {
      if (!payment.mode) continue;
      if (payment.mode === 'test' && current === 'live') {
        await this.change({ tenantId, userId: null }, (tx) =>
          this.endTry(tx, payment.id, TEST_PAYMENT, now),
        );
        continue;
      }
      let charge: Charge | null;
      try {
        charge = await this.paystack.verify(payment.mode, payment.reference);
      } catch (error) {
        this.logger.warn(`Paystack verify ${payment.reference}: ${(error as Error).message}`);
        continue;
      }
      const age = now.getTime() - payment.startedAt.getTime();
      if (charge) await this.settle(tenantId, payment.reference, charge, now);
      const neverArrived = !charge && !payment.checkoutUrl && age >= UNKNOWN_AFTER;
      const givenUp =
        payment.method === 'checkout' &&
        (!charge || charge.status === 'abandoned') &&
        age >= CHECKOUT_GIVEN_UP_AFTER;
      if (neverArrived || givenUp)
        await this.change({ tenantId, userId: null }, (tx) =>
          this.endTry(tx, payment.id, payment.failure ?? 'The payment was not finished.', now),
        );
    }
  }

  private endTry(tx: TenantTx, paymentId: string, failure: string, now: Date) {
    return tx
      .update(billingPayments)
      .set({ status: 'failed', failure, settledAt: now })
      .where(and(eq(billingPayments.id, paymentId), inArray(billingPayments.status, UNDER_WAY)));
  }

  private async lookUpMandates(tenantId: string, now: Date): Promise<void> {
    const pending = await this.db.withTenant({ tenantId, userId: null }, (tx) =>
      tx.select().from(billingMandates).where(eq(billingMandates.status, 'pending')),
    );
    const current = await this.paystack.mode();
    for (const mandate of pending) {
      const answer: Mandate =
        mandate.mode === current
          ? await this.paystack.mandate(mandate.mode, mandate.reference).catch((error: Error) => {
              this.logger.warn(`Paystack mandate: ${error.message}`);
              return { status: 'pending' } as const;
            })
          : // ADR 0032: once payments are real, an account from test mode is of no use.
            { status: current === 'live' ? 'failed' : 'pending' };
      const old = now.getTime() - mandate.startedAt.getTime() >= MANDATE_GIVEN_UP_AFTER;
      if (answer.status === 'pending' && !old) continue;
      await this.change({ tenantId, userId: null }, async (tx) => {
        await tx
          .update(billingMandates)
          .set({ status: answer.status === 'active' ? 'active' : 'failed', settledAt: now })
          .where(eq(billingMandates.id, mandate.id));
        if (answer.status === 'active')
          await this.keepAuthorization(
            tx,
            tenantId,
            mandate.mode,
            answer.authorization,
            mandate.email,
            now,
          );
      });
      if (answer.status !== 'active') continue;
      await this.chargeSaved(tenantId, mandate.billId, now);
    }
  }

  /** The dates: trial end, renewal, grace, and stations added. */
  private async advance(tx: TenantTx, tenantId: string, now: Date): Promise<void> {
    const [subscription] = await tx.select().from(subscriptions);
    if (!subscription) return;
    let { status } = subscriptionState(subscription, now);
    if (status === 'past_due' && subscription.cancelAtPeriodEnd) status = 'cancelled';
    if (status !== subscription.status) {
      await tx
        .update(subscriptions)
        .set({ status, updatedAt: now })
        .where(eq(subscriptions.id, subscription.id));
      await this.audit.record(tx, system(tenantId), {
        action: 'subscription.status',
        entityType: 'subscription',
        entityId: subscription.id,
        before: { status: subscription.status },
        after: { status },
      });
    }
    if (status === 'read_only' || status === 'cancelled') {
      // Those days cannot be used, so the missed renewal is no longer owed: a new period starts when they pay.
      await this.voidOpen(tx, tenantId, ['renewal'], now);
      return;
    }
    // A business that never chose a plan, or whose plan has no end date, owes nothing.
    if (!isPaidPlan(subscription) || !(await invoiceSeller(tx))) return;
    const stations = await this.stationCount(tx);
    if (status === 'past_due') await this.renewalBill(tx, tenantId, subscription, stations, now);
    else if (stations > subscription.paidStations)
      await this.stationsBill(tx, tenantId, subscription, stations, now);
  }

  /** BIL-05: charges what is due with the saved card, on days 0, 3 and 6. */
  private async chargeDue(tenantId: string, now: Date): Promise<void> {
    const due = await this.db.withTenant({ tenantId, userId: null }, (tx) =>
      this.nextCharges(tx).then((all) => all.filter((each) => each.at <= now)),
    );
    for (const { bill } of due) await this.chargeSaved(tenantId, bill.id, now);
  }

  /**
   * When each open bill is charged next by itself: renewals and added stations only. A plan somebody chose but
   * did not pay for is never charged to their saved card. Nothing is charged while a business is read-only.
   */
  private async nextCharges(tx: TenantTx): Promise<{ bill: Bill; at: Date }[]> {
    const [saved] = await tx
      .select({ id: billingAuthorizations.id })
      .from(billingAuthorizations)
      .where(await this.savedNow());
    const [subscription] = await tx.select().from(subscriptions);
    if (!saved || !subscription || ['read_only', 'cancelled'].includes(subscription.status))
      return [];
    const bills = await tx
      .select()
      .from(billingBills)
      .where(
        and(eq(billingBills.status, 'open'), inArray(billingBills.kind, ['renewal', 'stations'])),
      );
    const result: { bill: Bill; at: Date }[] = [];
    for (const bill of bills) {
      // BIL-03: the owner is sending the money.
      if (bill.byTransfer) continue;
      const tries = await tx
        .select()
        .from(billingPayments)
        .where(eq(billingPayments.billId, bill.id));
      // A mismatch took money: a person looks at it before anything more is charged.
      if (tries.some((each) => [...UNDER_WAY, 'mismatch'].includes(each.status))) continue;
      const failed = tries.filter((each) => each.method === 'authorization').length;
      const at = nextChargeAt(bill.dueAt, failed);
      if (at) result.push({ bill, at });
    }
    return result;
  }

  /** When to look at this business next. */
  private async plan(tx: TenantTx, tenantId: string, now: Date): Promise<void> {
    const [subscription] = await tx.select().from(subscriptions);
    const later = (ms: number) => new Date(now.getTime() + ms);
    const times = [later(DAY)];
    if (subscription) {
      const { trialEndsAt, currentPeriodEndsAt } = subscription;
      if (trialEndsAt)
        times.push(
          trialEndsAt,
          ...TRIAL_NOTICE_DAYS.map((days) => new Date(trialEndsAt.getTime() - days * DAY)),
        );
      if (currentPeriodEndsAt)
        times.push(
          ...[...DUNNING_DAYS, GRACE_DAYS].map(
            (days) => new Date(currentPeriodEndsAt.getTime() + days * DAY),
          ),
        );
    }
    for (const override of await this.endingOverrides(tx, now))
      times.push(overrideNoticeAt(override));
    for (const { at } of await this.nextCharges(tx)) times.push(at);
    const waiting = [
      ...(await tx
        .select({ since: billingPayments.startedAt })
        .from(billingPayments)
        .where(inArray(billingPayments.status, UNDER_WAY))),
      ...(await tx
        .select({ since: billingMandates.startedAt })
        .from(billingMandates)
        .where(eq(billingMandates.status, 'pending'))),
    ];
    for (const { since } of waiting)
      times.push(later(now.getTime() - since.getTime() < 60 * MINUTE ? MINUTE : 15 * MINUTE));
    const [unsent] = await tx
      .select({ id: billingNotices.id })
      .from(billingNotices)
      .where(isNull(billingNotices.sentAt))
      .limit(1);
    if (unsent) times.push(later(5 * MINUTE));
    const next = new Date(Math.min(...times.filter((at) => at > now).map((at) => at.getTime())));
    await tx
      .update(billingSchedule)
      .set({ nextAt: next })
      .where(eq(billingSchedule.tenantId, tenantId));
  }

  /** Up to `limit` businesses that are due, each given to one worker only. */
  async claimDue(limit: number, now = new Date()): Promise<string[]> {
    return this.db.withUser(null, async (tx) => {
      const due = await tx
        .select({ tenantId: billingSchedule.tenantId })
        .from(billingSchedule)
        .where(sql`${billingSchedule.nextAt} <= ${now}`)
        .orderBy(asc(billingSchedule.nextAt))
        .limit(limit)
        .for('update', { skipLocked: true });
      const ids = due.map((row) => row.tenantId);
      // Should this worker stop half way, another takes them up in five minutes.
      if (ids.length > 0)
        await tx
          .update(billingSchedule)
          .set({ nextAt: new Date(now.getTime() + 5 * MINUTE) })
          .where(inArray(billingSchedule.tenantId, ids));
      return ids;
    });
  }

  /** The worker looks at this business again by then. */
  async lookAgain(tx: TenantTx, tenantId: string, at: Date): Promise<void> {
    await tx
      .insert(billingSchedule)
      .values({ tenantId, nextAt: at })
      .onConflictDoUpdate({
        target: billingSchedule.tenantId,
        set: { nextAt: sql`least(${billingSchedule.nextAt}, excluded.next_at)` },
      });
  }

  // ---- Making bills

  private async subscribeBill(
    tx: TenantTx,
    caller: Caller,
    subscription: Subscription,
    wanted: Terms,
    stations: number,
    now: Date,
  ): Promise<Bill> {
    await this.assertFits(tx, wanted, stations);
    const startsAt = nextPeriodStart(subscription, now);
    const extras = await this.unpaidStations(tx);
    const all: BillKind[] = ['subscribe', 'renewal', 'stations', 'upgrade', 'addon'];
    if (!(await this.voidOpen(tx, caller.tenantId, all, now))) throw underWay();
    return this.makeBill(tx, caller.tenantId, subscription, {
      kind: 'subscribe',
      terms: wanted,
      stations,
      startsAt,
      endsAt: periodEnd(startsAt, wanted.interval, Number(lagosDate(startsAt).slice(8))),
      ...(await this.price(tx, wanted, stations)),
      extras,
      now,
    });
  }

  private async renewalBill(
    tx: TenantTx,
    tenantId: string,
    subscription: PaidSubscription,
    stations: number,
    now: Date,
  ): Promise<void> {
    const [existing] = await tx
      .select({ id: billingBills.id })
      .from(billingBills)
      .where(and(eq(billingBills.status, 'open'), eq(billingBills.kind, 'renewal')));
    if (existing) return;
    const { terms, startsAt, endsAt } = await this.renewalTerms(tx, subscription);
    const extras = await this.unpaidStations(tx);
    // One of them is being paid right now: the renewal waits for the next look, a minute later.
    if (!(await this.voidOpen(tx, tenantId, ['stations', 'upgrade', 'addon'], now))) return;
    await this.makeBill(tx, tenantId, subscription, {
      kind: 'renewal',
      terms,
      stations,
      startsAt,
      endsAt,
      ...(await this.price(tx, terms, stations)),
      extras,
      now: startsAt,
    });
  }

  private async renewalTerms(tx: TenantTx, subscription: PaidSubscription) {
    const startsAt = subscription.currentPeriodEndsAt;
    const plan = await this.versionById(
      tx,
      await this.planChanges.versionAt(tx, subscription, startsAt),
    );
    const terms: Terms = {
      plan,
      interval: subscription.nextInterval ?? subscription.billingInterval,
      addons: await this.addons.atRenewal(tx, plan.id, startsAt),
    };
    const endsAt = periodEnd(startsAt, terms.interval, subscription.anchorDay ?? 1);
    return { terms, startsAt, endsAt };
  }

  /** BIL-14: what the next renewal will cost if nothing changes before it; null when there is none to come. */
  async nextRenewal(
    tx: TenantTx,
    now: Date,
  ): Promise<(Amounts & { startsAt: Date; endsAt: Date }) | null> {
    const subscription = await this.subscription(tx);
    if (
      !isPaidPlan(subscription) ||
      subscription.cancelAtPeriodEnd ||
      subscriptionState(subscription, now).status !== 'active'
    )
      return null;
    const { terms, startsAt, endsAt } = await this.renewalTerms(tx, subscription);
    const stations = await this.stationCount(tx);
    const { price, couponCode } = await this.price(tx, terms, stations);
    const lines = [
      ...priceLines(terms, stations, { startsAt, endsAt }, price, couponCode),
      ...(await this.unpaidStations(tx)),
    ];
    return { lines, ...withVat(sumOf(lines), await vatRateNow(tx, startsAt)), startsAt, endsAt };
  }

  /** BIL-06: stations added in a period pay for the days left. */
  private async stationsBill(
    tx: TenantTx,
    tenantId: string,
    subscription: PaidSubscription,
    stations: number,
    now: Date,
  ): Promise<void> {
    const open = await tx
      .select()
      .from(billingBills)
      .where(and(eq(billingBills.status, 'open'), eq(billingBills.kind, 'stations')));
    if (open.some((bill) => bill.terms.stations >= stations)) return;
    // Another station since: one bill for all of them, unless the first is being paid right now.
    if (!(await this.voidOpen(tx, tenantId, ['stations'], now))) return;
    const period = {
      startsAt: subscription.currentPeriodStartedAt,
      endsAt: subscription.currentPeriodEndsAt,
    };
    const terms = await this.termsNow(tx, subscription, now);
    const paid = subscription.paidStations;
    const coupon = await this.couponOfPeriod(tx);
    const priced = (count: number) => ({
      coupon,
      pricePerStationKobo: perStation(terms),
      stations: count,
      interval: terms.interval,
    });
    const netKobo = changePrice(priced(paid), priced(stations), period, now);
    if (netKobo === 0n) {
      await tx
        .update(subscriptions)
        .set({ paidStations: stations, updatedAt: now })
        .where(eq(subscriptions.id, subscription.id));
      return;
    }
    const from = now > period.startsAt ? now : period.startsAt;
    await this.makeBill(tx, tenantId, subscription, {
      kind: 'stations',
      terms,
      stations,
      ...period,
      lines: [
        {
          label: `${stationsText(stations - paid)} added to ${[terms.plan, ...terms.addons].map((each) => each.name).join(' and ')}, ${periodText(from, period.endsAt)}`,
          amountKobo: String(netKobo),
        },
      ],
      now,
    });
  }

  /** BR-SUB-05: an upgrade pays the difference for the days left, and counts once paid. */
  private async upgradeBill(
    tx: TenantTx,
    caller: Caller,
    subscription: Subscription,
    current: Terms['plan'],
    wanted: Terms,
    now: Date,
  ): Promise<Bill> {
    if (!isPaidPlan(subscription)) throw new Error('An upgrade needs a paid plan');
    if (!(await this.voidOpen(tx, caller.tenantId, ['upgrade', 'addon'], now))) throw underWay();
    const period = {
      startsAt: subscription.currentPeriodStartedAt,
      endsAt: subscription.currentPeriodEndsAt,
    };
    const coupon = await this.couponOfPeriod(tx);
    const priced = (pricePerStationKobo: bigint) => ({
      coupon,
      pricePerStationKobo,
      stations: subscription.paidStations,
      interval: subscription.billingInterval,
    });
    const from = now > period.startsAt ? now : period.startsAt;
    const before = await this.termsNow(tx, subscription, now);
    const ending = before.addons.filter(
      (addon) => !wanted.addons.some((each) => each.addonId === addon.addonId),
    );
    return this.makeBill(tx, caller.tenantId, subscription, {
      kind: 'upgrade',
      terms: wanted,
      stations: subscription.paidStations,
      ...period,
      lines: [
        {
          label: `Upgrade from ${current.name} to ${wanted.plan.name}, ${stationsText(subscription.paidStations)}, ${periodText(from, period.endsAt)}${ending.map((each) => `; the ${each.name} add-on ends`).join('')}`,
          amountKobo: String(
            changePrice(priced(perStation(before)), priced(perStation(wanted)), period, now),
          ),
        },
      ],
      now,
    });
  }

  /** BIL-13, BR-SUB-05: an add-on pays for the days left, for the stations the period is paid for. */
  private async addonBill(tx: TenantTx, caller: Caller, addonId: string, now: Date): Promise<Bill> {
    const subscription = await this.subscription(tx);
    const { status, suspended: isSuspended } = subscriptionState(subscription, now);
    if (isSuspended) throw suspended();
    if (!isPaidPlan(subscription) || status !== 'active')
      throw new ConflictException({
        code: 'NO_PAID_PLAN',
        message: 'Pay for a plan first. Then you can add to it.',
      });
    const before = await this.termsNow(tx, subscription, now);
    const addon = await this.addons.wanted(tx, before.plan.id, addonId, now);
    // An upgrade that is open would pay for the add-ons of before.
    if (!(await this.voidOpen(tx, caller.tenantId, ['upgrade', 'addon'], now))) throw underWay();
    const period = {
      startsAt: subscription.currentPeriodStartedAt,
      endsAt: subscription.currentPeriodEndsAt,
    };
    const stations = subscription.paidStations;
    const coupon = await this.couponOfPeriod(tx);
    const priced = (terms: Terms) => ({
      coupon,
      pricePerStationKobo: perStation(terms),
      stations,
      interval: terms.interval,
    });
    const from = now > period.startsAt ? now : period.startsAt;
    return this.makeBill(tx, caller.tenantId, subscription, {
      kind: 'addon',
      terms: { ...before, addons: [addon] },
      stations,
      ...period,
      lines: [
        {
          label: `${addon.name} add-on, ${stationsText(stations)}, ${periodText(from, period.endsAt)}`,
          amountKobo: String(
            changePrice(
              priced(before),
              priced({ ...before, addons: [...before.addons, addon] }),
              period,
              now,
            ),
          ),
        },
      ],
      now,
    });
  }

  /** What the running period is paid for. */
  private async termsNow(tx: TenantTx, subscription: PaidSubscription, now: Date): Promise<Terms> {
    const plan = await this.versionById(tx, subscription.planVersionId);
    return {
      plan,
      interval: subscription.billingInterval,
      addons: await this.addons.running(tx, plan.id, now),
    };
  }

  /** The price of a whole period, with the business's coupon if it has months left (BIL-09). */
  private async price(tx: TenantTx, terms: Terms, stations: number) {
    const [coupon] = await tx
      .select()
      .from(billingCoupons)
      .where(sql`${billingCoupons.monthsLeft} > 0`);
    const price = periodPrice({
      pricePerStationKobo: perStation(terms),
      stations,
      interval: terms.interval,
      coupon: coupon && { discount: discountOf(coupon), monthsLeft: coupon.monthsLeft },
    });
    return {
      price,
      coupon:
        coupon && price.couponMonthsUsed > 0
          ? { id: coupon.id, months: price.couponMonthsUsed }
          : undefined,
      couponCode: coupon?.code,
    };
  }

  /** BIL-06, BIL-09: a change inside a period gets the discount the period itself got. */
  private async couponOfPeriod(tx: TenantTx) {
    const [coupon] = await tx
      .select()
      .from(billingCoupons)
      .where(sql`${billingCoupons.monthsInPeriod} > 0`);
    return coupon && { discount: discountOf(coupon), monthsLeft: coupon.monthsInPeriod };
  }

  /** Lines, VAT and total. A bill that comes to nothing is paid as it is made. */
  private async makeBill(
    tx: TenantTx,
    tenantId: string,
    subscription: Subscription,
    bill: {
      kind: BillKind;
      terms: Terms;
      stations: number;
      startsAt: Date;
      endsAt: Date;
      price?: PeriodPrice;
      coupon?: BillTerms['coupon'];
      couponCode?: string | undefined;
      extras?: BillLine[];
      lines?: BillLine[];
      now: Date;
    },
  ): Promise<Bill> {
    if (!(await invoiceSeller(tx))) throw notSetUp();
    const lines = [...(bill.lines ?? [])];
    if (bill.price)
      lines.push(...priceLines(bill.terms, bill.stations, bill, bill.price, bill.couponCode));
    lines.push(...(bill.extras ?? []));
    const vat = withVat(sumOf(lines), await vatRateNow(tx, bill.now));
    const terms: BillTerms = {
      planVersionId: bill.terms.plan.versionId,
      planName: bill.terms.plan.name,
      interval: bill.terms.interval,
      stations: bill.stations,
      periodStartsAt: bill.startsAt.toISOString(),
      periodEndsAt: bill.endsAt.toISOString(),
      ...(bill.coupon ? { coupon: bill.coupon } : {}),
      ...(bill.terms.addons.length > 0
        ? {
            addons: bill.terms.addons.map(({ addonId, versionId, name }) => ({
              addonId,
              versionId,
              name,
            })),
          }
        : {}),
    };
    const [made] = await tx
      .insert(billingBills)
      .values({
        tenantId,
        subscriptionId: subscription.id,
        kind: bill.kind,
        terms,
        lines,
        ...vat,
        dueAt: bill.now,
      })
      .returning();
    if (vat.totalKobo > 0n) return made!;
    await this.markPaid(tx, tenantId, made!, null, bill.now);
    return { ...made!, status: 'paid' };
  }

  /**
   * BIL-06: stations added in the last period that were never paid for go on the next bill.
   *
   * TODO(PRD-GAP): the PRD does not say what happens when the charge for an added station fails. It does not make
   * the business read-only (BR-SUB-02 names only a trial's end and a failed renewal).
   */
  private async unpaidStations(tx: TenantTx): Promise<BillLine[]> {
    const open = await tx
      .select()
      .from(billingBills)
      .where(and(eq(billingBills.status, 'open'), eq(billingBills.kind, 'stations')));
    return open.flatMap((bill) => bill.lines);
  }

  /** False when one of them is being paid right now and has to be left. */
  private async voidOpen(
    tx: TenantTx,
    tenantId: string,
    kinds: BillKind[],
    now: Date,
  ): Promise<boolean> {
    const bills = await tx
      .select()
      .from(billingBills)
      .where(and(eq(billingBills.status, 'open'), inArray(billingBills.kind, kinds)));
    for (const bill of bills) {
      const tries = await tx
        .select()
        .from(billingPayments)
        .where(
          and(eq(billingPayments.billId, bill.id), inArray(billingPayments.status, UNDER_WAY)),
        );
      // An opened page that nobody paid on can go; a charge that may be going through can't.
      if (tries.some((each) => each.status === 'processing' || !each.checkoutUrl)) return false;
      for (const each of tries) await this.endTry(tx, each.id, 'Replaced by another bill.', now);
      await tx.update(billingBills).set({ status: 'void' }).where(eq(billingBills.id, bill.id));
      await this.audit.record(tx, system(tenantId), {
        action: 'billing.bill_void',
        entityType: 'billing_bill',
        entityId: bill.id,
        before: { kind: bill.kind, totalKobo: String(bill.totalKobo) },
      });
    }
    return true;
  }

  /** Before a button makes a new bill: whatever is under way is looked up, and a charge still going is waited for. */
  private async clearWay(tenantId: string, method: PayMethod, now: Date): Promise<void> {
    if (await this.paystack.mode()) await this.lookUp(tenantId, now);
    else if (method !== 'transfer') throw notSetUp();
    await this.db.withTenant({ tenantId, userId: null }, async (tx) => {
      const tries = await tx
        .select()
        .from(billingPayments)
        .where(inArray(billingPayments.status, UNDER_WAY));
      if (tries.some((each) => each.status === 'processing' || !each.checkoutUrl)) throw underWay();
    });
  }

  // ---- Reading

  async subscription(tx: TenantTx): Promise<Subscription> {
    const [row] = await tx.select().from(subscriptions);
    if (!row) throw new NotFoundException({ code: 'NO_SUBSCRIPTION' });
    return row;
  }

  /** BIL-02: the quantity is the number of active stations; a business without one pays for its first. */
  async stationCount(tx: TenantTx): Promise<number> {
    return Math.max(1, Number(await this.entitlements.usage(tx, 'stations')));
  }

  private async versionById(tx: TenantTx, id: string): Promise<Terms['plan']> {
    const [row] = await tx
      .select({
        id: plans.id,
        versionId: planVersions.id,
        key: plans.key,
        name: plans.name,
        priceKobo: planVersions.pricePerStationKobo,
      })
      .from(planVersions)
      .innerJoin(plans, eq(plans.id, planVersions.planId))
      .where(eq(planVersions.id, id));
    return row!;
  }

  /** BR-SUB-06: whoever chooses a plan gets its latest version. */
  private async latestVersion(tx: TenantTx, planKey: string): Promise<Terms['plan']> {
    const [row] = await tx
      .select({
        id: plans.id,
        versionId: planVersions.id,
        key: plans.key,
        name: plans.name,
        priceKobo: planVersions.pricePerStationKobo,
      })
      .from(planVersions)
      .innerJoin(plans, eq(plans.id, planVersions.planId))
      .where(and(eq(plans.key, planKey), eq(plans.status, 'active')))
      .orderBy(desc(planVersions.version))
      .limit(1);
    if (!row)
      throw new NotFoundException({
        code: 'PLAN_NOT_FOUND',
        message: 'This plan is not available.',
      });
    return row;
  }

  /** BR-SUB-04: a plan whose limits, with the add-ons that stay, are below what is used now can't be chosen. */
  private async assertFits(tx: TenantTx, { plan, addons }: Terms, stations: number): Promise<void> {
    const limits = await tx
      .select()
      .from(planVersionLimits)
      .where(eq(planVersionLimits.planVersionId, plan.versionId));
    const together = effectiveEntitlements([
      { features: {}, limits: Object.fromEntries(limits.map((row) => [row.limitKey, row.value])) },
      ...addons.map((addon) => ({ features: {}, limits: addon.limits })),
    ]);
    const over: string[] = [];
    for (const limitKey of ['stations', 'users', 'devices'] as const) {
      const allowed = tenantLimit(limitKey, together.limits[limitKey], BigInt(stations));
      const used = await this.entitlements.usage(tx, limitKey);
      if (allowed !== null && used > allowed)
        over.push(`${String(used)} ${limitKey} (this plan allows ${String(allowed)})`);
    }
    if (over.length > 0)
      throw new ConflictException({
        code: 'USAGE_ABOVE_PLAN',
        message: `You have ${over.join(' and ')}. Bring them within the plan first.`,
      });
  }

  private async emailOf(caller: Caller): Promise<string> {
    const [row] = await this.db.withTenant(caller, (tx) =>
      tx.select({ email: users.email }).from(users).where(eq(users.id, caller.userId)),
    );
    return row!.email;
  }

  /** One thing at a time per business: two requests, two workers or a webhook take turns. */
  change<T>(
    context: { tenantId: string; userId: string | null },
    fn: (tx: TenantTx) => Promise<T>,
  ): Promise<T> {
    return this.db.withTenant(context, async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`billing:${context.tenantId}`}))`,
      );
      return fn(tx);
    });
  }
}

/** NFR-11: a backup was put back, and what was paid since is being asked. It takes a minute. */
const notYet = () =>
  new ConflictException({
    code: 'PAYMENTS_BEING_CHECKED',
    message: 'We are checking the latest payments. Try again in a few minutes.',
  });

const noteFor = (payment: Payment, bill: Bill): string =>
  sealNote(
    {
      reference: payment.reference,
      method: payment.method as 'checkout' | 'authorization',
      bill: {
        id: bill.id,
        kind: bill.kind,
        terms: bill.terms,
        lines: bill.lines,
        netKobo: String(bill.netKobo),
        vatRateBp: bill.vatRateBp,
        vatKobo: String(bill.vatKobo),
        totalKobo: String(bill.totalKobo),
        dueAt: bill.dueAt.toISOString(),
      },
    },
    payment.tenantId,
  );

/** ADR 0032. */
const TEST_PAYMENT = 'This was a test payment, which pays for nothing.';
const MISMATCH =
  'The amount that was paid is not the amount that was asked. We are looking into it.';

type PaidSubscription = Subscription & {
  billingInterval: BillingInterval;
  paidStations: number;
  currentPeriodStartedAt: Date;
  currentPeriodEndsAt: Date;
};
function isPaidPlan(subscription: Subscription): subscription is PaidSubscription {
  return !!(
    subscription.billingInterval &&
    subscription.paidStations &&
    subscription.currentPeriodStartedAt &&
    subscription.currentPeriodEndsAt
  );
}

const system = (tenantId: string) => ({ tenantId, userId: null, deviceId: null });
const actor = (caller: Caller) => ({ ...caller, deviceId: null });

/** ADM-04: no money is taken from a business that could not use what it pays for. */
const suspended = () =>
  new ConflictException({
    code: 'BUSINESS_SUSPENDED',
    message: 'Dip Ledger has suspended this business, so nothing can be paid now.',
  });

const underWay = () =>
  new ConflictException({
    code: 'PAYMENT_UNDER_WAY',
    message:
      'A payment is still being processed. Wait for it to finish, so you are not charged twice.',
  });

const couponRefused = (code: string, message: string) => new ConflictException({ code, message });

/** BIL-03: only a yearly plan. */
function assertYearly(interval: BillingInterval): void {
  if (interval !== 'annual')
    throw new ConflictException({
      code: 'TRANSFER_YEARLY_ONLY',
      message: 'Only a yearly plan can be paid by bank transfer.',
    });
}

/** What the owner writes on the transfer. Short enough for any bank's app. */
export const transferReference = (billId: string) => `DL-${billId.slice(0, 8).toUpperCase()}`;

export const transferDetails = (
  account: Omit<TransferDetails, 'reference'> | null,
  billId: string,
): TransferDetails | null => account && { ...account, reference: transferReference(billId) };

const discountOf = (coupon: typeof billingCoupons.$inferSelect): CouponDiscount =>
  coupon.kind === 'percent'
    ? { kind: 'percent', percentBp: coupon.percentBp! }
    : { kind: 'fixed', amountKobo: coupon.amountKobo! };

type Amounts = Pick<Bill, 'lines' | 'netKobo' | 'vatRateBp' | 'vatKobo' | 'totalKobo'>;
const sumOf = (lines: readonly BillLine[]) =>
  lines.reduce((sum, line) => sum + BigInt(line.amountKobo), 0n);
/** Kobo as digits, for the wire. */
export const amounts = (from: Amounts): BillAmounts => ({
  lines: from.lines,
  netKobo: String(from.netKobo),
  vatRateBp: from.vatRateBp,
  vatKobo: String(from.vatKobo),
  totalKobo: String(from.totalKobo),
});

const notSetUp = () =>
  new HttpException(
    {
      code: 'BILLING_NOT_SET_UP',
      message: 'Online payment is not set up yet. Please try again later.',
    },
    HttpStatus.CONFLICT,
  );

/**
 * BIL-13: the plan and its add-ons, for one station a month.
 *
 * TODO(PRD-GAP): the PRD does not say whether the discounts (yearly, volume, coupon) count for add-ons too. Default:
 * they do, as an add-on is a price for a station on top of the plan's.
 */
const perStation = ({ plan, addons }: Terms) =>
  addons.reduce((sum, addon) => sum + addon.priceKobo, plan.priceKobo);

const INTERVAL_NAMES: Record<BillingInterval, string> = {
  monthly: 'monthly',
  quarterly: 'quarterly',
  annual: 'yearly',
};

function priceLines(
  terms: Terms,
  stations: number,
  { startsAt, endsAt }: { startsAt: Date; endsAt: Date },
  price: PeriodPrice,
  couponCode?: string,
): BillLine[] {
  const { plan, interval, addons } = terms;
  const gross = (priceKobo: bigint) => (price.grossKobo * priceKobo) / (perStation(terms) || 1n);
  const lines = [
    {
      label: `${plan.name}, ${stationsText(stations)}, ${INTERVAL_NAMES[interval]}, ${periodText(startsAt, endsAt)}`,
      amountKobo: gross(plan.priceKobo),
    },
    ...addons.map((addon) => ({
      label: `${addon.name} add-on, ${stationsText(stations)}`,
      amountKobo: gross(addon.priceKobo),
    })),
    {
      label: interval === 'annual' ? 'Paid yearly: 2 months free' : 'Paid quarterly: 5% off',
      amountKobo: -price.intervalDiscountKobo,
    },
    {
      label: `Volume discount, ${price.volumeDiscountBp / 100}%`,
      amountKobo: -price.volumeDiscountKobo,
    },
    { label: `Coupon ${couponCode ?? ''}`.trim(), amountKobo: -price.couponDiscountKobo },
  ];
  return lines
    .filter((line, index) => index === 0 || line.amountKobo !== 0n)
    .map((line) => ({ label: line.label, amountKobo: String(line.amountKobo) }));
}

/** Days of grace left, for the notices and the page. */
export const graceDaysLeft = (status: SubscriptionStatus, readOnlyAt: Date | null, now: Date) =>
  status === 'past_due' && readOnlyAt ? daysBetween(now, readOnlyAt) : null;
