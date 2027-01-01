import { Inject, Injectable } from '@nestjs/common';
import {
  asc,
  billingAuthorizations,
  billingBills,
  billingInvoices,
  billingPayments,
  desc,
  eq,
  planVersions,
  plans,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import { subscriptionState, type BillingInterval } from '@dip-ledger/domain';
import type { BillingOverview } from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../database/database.module.js';
import { BillingService, graceDaysLeft, type Caller } from './billing.service.js';
import { invoiceNumber } from './invoice-pdf.js';
import { Paystack } from './paystack.js';
import { invoiceSeller, vatRateNow } from './platform-settings.js';

const iso = (at: Date | null) => at?.toISOString() ?? null;

/** What the billing page shows. Nothing here has an authorisation code in it. */
@Injectable()
export class BillingReader {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly billing: BillingService,
    private readonly paystack: Paystack,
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
      .where(eq(billingAuthorizations.active, true));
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
    return {
      ready: this.paystack.ready && !!(await invoiceSeller(tx)),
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
}
