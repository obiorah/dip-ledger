import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { planVersions } from './plans.js';
import { subscriptions } from './subscriptions.js';
import { tenants } from './tenants.js';

// What a business owes Dip Ledger and how it paid (BIL-02 to BIL-07, ADR 0030).
//
// A bill is what is owed: it is open, then paid or void. A payment is one try at collecting it. An invoice is made
// with the payment that settles a bill, gets the next number, and never changes.

const tenantId = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id);
const at = (name: string) => timestamp(name, { withTimezone: true });
const kobo = (name: string) => bigint(name, { mode: 'bigint' });
/** ADR 0032: whether Paystack's test or its live key made it. The two never mix. */
const mode = () => text('mode').$type<'test' | 'live'>();

/** What a paid bill changes on the subscription. Instants are ISO strings. */
export interface BillTerms {
  planVersionId: string;
  planName: string;
  interval: 'monthly' | 'quarterly' | 'annual';
  stations: number;
  periodStartsAt: string;
  periodEndsAt: string;
  /** BIL-09: the business's coupon and how many of its months this period uses up once paid. */
  coupon?: { id: string; months: number };
  /** BIL-13: the add-ons it pays for. */
  addons?: { addonId: string; versionId: string; name: string }[];
}

/** One line of a bill or an invoice. Kobo as digits, as JSON numbers are floating point (BR-NUM-01). */
export interface BillLine {
  label: string;
  amountKobo: string;
}

export const billingBills = pgTable(
  'billing_bills',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    subscriptionId: uuid('subscription_id').notNull(),
    /** subscribe (a first or new period), renewal, stations (added in a period) or upgrade. */
    kind: text('kind').notNull(),
    /** open, paid or void. */
    status: text('status').notNull().default('open'),
    terms: jsonb('terms').$type<BillTerms>().notNull(),
    lines: jsonb('lines').$type<BillLine[]>().notNull(),
    netKobo: kobo('net_kobo').notNull(),
    vatRateBp: integer('vat_rate_bp').notNull(),
    vatKobo: kobo('vat_kobo').notNull(),
    totalKobo: kobo('total_kobo').notNull(),
    dueAt: at('due_at').notNull(),
    /** BIL-03: the owner pays it by bank transfer, so the saved card is left alone. */
    byTransfer: boolean('by_transfer').notNull().default(false),
    paidAt: at('paid_at'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (table) => [
    unique('billing_bills_tenant_id_id_key').on(table.tenantId, table.id),
    foreignKey({
      name: 'billing_bills_subscription_fk',
      columns: [table.tenantId, table.subscriptionId],
      foreignColumns: [subscriptions.tenantId, subscriptions.id],
    }),
    // The same thing is never owed twice, whatever two workers or a second press of a button do.
    uniqueIndex('billing_bills_one_open')
      .on(table.tenantId, table.kind)
      .where(sql`status = 'open'`),
  ],
);

/** BIL-02: a card or bank account the customer let us charge. At most one is in use. */
export const billingAuthorizations = pgTable(
  'billing_authorizations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    mode: mode().notNull(),
    /** AES-256-GCM, bound to the tenant. Never logged and never sent to a browser. */
    codeEncrypted: text('code_encrypted').notNull(),
    /** Paystack charges an authorisation only with the email it was made with. */
    email: text('email').notNull(),
    /** card or direct_debit. */
    channel: text('channel').notNull(),
    brand: text('brand'),
    last4: text('last4'),
    expMonth: text('exp_month'),
    expYear: text('exp_year'),
    bank: text('bank'),
    active: boolean('active').notNull().default(true),
    createdAt: at('created_at').notNull().defaultNow(),
    removedAt: at('removed_at'),
  },
  (table) => [
    unique('billing_authorizations_tenant_id_id_key').on(table.tenantId, table.id),
    uniqueIndex('billing_authorizations_one_active')
      .on(table.tenantId, table.mode)
      .where(sql`active`),
    check('billing_authorizations_mode', sql`mode IN ('test', 'live')`),
  ],
);

/** BIL-02: a direct debit the customer is approving at their bank; the worker asks Paystack what became of it. */
export const billingMandates = pgTable(
  'billing_mandates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    mode: mode().notNull(),
    /** Paystack's, from starting the mandate. */
    reference: text('reference').notNull(),
    /** The bill it was set up to pay: charged as soon as the bank has approved. */
    billId: uuid('bill_id').notNull(),
    email: text('email').notNull(),
    /** pending, active or failed. */
    status: text('status').notNull().default('pending'),
    startedAt: at('started_at').notNull().defaultNow(),
    settledAt: at('settled_at'),
  },
  (table) => [
    unique('billing_mandates_reference_key').on(table.tenantId, table.reference),
    foreignKey({
      name: 'billing_mandates_bill_fk',
      columns: [table.tenantId, table.billId],
      foreignColumns: [billingBills.tenantId, billingBills.id],
    }),
    uniqueIndex('billing_mandates_one_pending')
      .on(table.tenantId)
      .where(sql`status = 'pending'`),
    check('billing_mandates_mode', sql`mode IN ('test', 'live')`),
  ],
);

export const billingPayments = pgTable(
  'billing_payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    billId: uuid('bill_id').notNull(),
    /** Ours, sent to Paystack before anything is charged, so a try without an answer can be looked up. */
    reference: text('reference').notNull().unique(),
    /** checkout (Paystack's page), authorization (charged by us) or transfer (BIL-03). */
    method: text('method').notNull(),
    /** null for a bank transfer, which is never a test. */
    mode: mode(),
    /**
     * started, processing (Paystack is still working on it), succeeded, failed, or mismatch (money came in that
     * is not what was asked for: never counted as paid).
     */
    status: text('status').notNull().default('started'),
    amountKobo: kobo('amount_kobo').notNull(),
    authorizationId: uuid('authorization_id'),
    checkoutUrl: text('checkout_url'),
    /** How the customer paid, as Paystack says it: card, bank_transfer, direct_debit, … */
    channel: text('channel'),
    failure: text('failure'),
    /** It succeeded after the bill was already paid another way: the money has to go back (ADR 0030). */
    surplus: boolean('surplus').notNull().default(false),
    startedAt: at('started_at').notNull().defaultNow(),
    checkedAt: at('checked_at'),
    settledAt: at('settled_at'),
  },
  (table) => [
    unique('billing_payments_tenant_id_id_key').on(table.tenantId, table.id),
    foreignKey({
      name: 'billing_payments_bill_fk',
      columns: [table.tenantId, table.billId],
      foreignColumns: [billingBills.tenantId, billingBills.id],
    }),
    foreignKey({
      name: 'billing_payments_authorization_fk',
      columns: [table.tenantId, table.authorizationId],
      foreignColumns: [billingAuthorizations.tenantId, billingAuthorizations.id],
    }),
    // Two workers never have two tries under way for one bill.
    uniqueIndex('billing_payments_one_under_way')
      .on(table.tenantId, table.billId)
      .where(sql`status IN ('started', 'processing')`),
    check(
      'billing_payments_mode',
      sql`CASE WHEN method = 'transfer' THEN mode IS NULL ELSE mode IS NOT NULL AND mode IN ('test', 'live') END`,
    ),
  ],
);

/** Who an invoice is from or to, as they were when it was made. */
export interface InvoiceParty {
  name: string;
  address: string | null;
  tin: string | null;
  rcNumber?: string | null;
  email?: string | null;
  phone?: string | null;
}

/** BIL-07: append-only. */
export const billingInvoices = pgTable(
  'billing_invoices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    /** One series for the whole platform, without gaps (billing_invoice_counter). */
    number: bigint('number', { mode: 'bigint' }).notNull().unique(),
    billId: uuid('bill_id').notNull(),
    paymentId: uuid('payment_id'),
    seller: jsonb('seller').$type<InvoiceParty>().notNull(),
    buyer: jsonb('buyer').$type<InvoiceParty>().notNull(),
    lines: jsonb('lines').$type<BillLine[]>().notNull(),
    netKobo: kobo('net_kobo').notNull(),
    vatRateBp: integer('vat_rate_bp').notNull(),
    vatKobo: kobo('vat_kobo').notNull(),
    totalKobo: kobo('total_kobo').notNull(),
    periodStartsAt: at('period_starts_at').notNull(),
    periodEndsAt: at('period_ends_at').notNull(),
    paidAt: at('paid_at').notNull(),
    issuedAt: at('issued_at').notNull().defaultNow(),
  },
  (table) => [
    unique('billing_invoices_tenant_id_id_key').on(table.tenantId, table.id),
    unique('billing_invoices_bill_key').on(table.tenantId, table.billId),
    foreignKey({
      name: 'billing_invoices_bill_fk',
      columns: [table.tenantId, table.billId],
      foreignColumns: [billingBills.tenantId, billingBills.id],
    }),
    foreignKey({
      name: 'billing_invoices_payment_fk',
      columns: [table.tenantId, table.paymentId],
      foreignColumns: [billingPayments.tenantId, billingPayments.id],
    }),
  ],
);

/** BIL-04: every signed webhook event about this tenant, so each is handled once. Append-only. */
export const billingEvents = pgTable(
  'billing_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    /** The event's name and the id of what it is about. The body is not kept: it holds an authorisation code. */
    eventKey: text('event_key').notNull(),
    reference: text('reference'),
    receivedAt: at('received_at').notNull().defaultNow(),
  },
  (table) => [unique('billing_events_key').on(table.tenantId, table.eventKey)],
);

/** BIL-05, BIL-07: an email the owner is to get, once. Sent by the worker, tried again until it goes. */
export const billingNotices = pgTable(
  'billing_notices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    /** What makes it one notice, such as invoice:<id>. */
    noticeKey: text('notice_key').notNull(),
    kind: text('kind').notNull(),
    invoiceId: uuid('invoice_id'),
    /** ADM-04: the words themselves, for a notice about what a platform admin did. */
    message: jsonb('message').$type<{ subject: string; text: string }>(),
    createdAt: at('created_at').notNull().defaultNow(),
    attempts: integer('attempts').notNull().default(0),
    sentAt: at('sent_at'),
  },
  (table) => [
    unique('billing_notices_key').on(table.tenantId, table.noticeKey),
    index('billing_notices_unsent_idx')
      .on(table.tenantId)
      .where(sql`sent_at IS NULL`),
    foreignKey({
      name: 'billing_notices_invoice_fk',
      columns: [table.tenantId, table.invoiceId],
      foreignColumns: [billingInvoices.tenantId, billingInvoices.id],
    }),
  ],
);

/** BIL-09: a coupon a business took, with its discount as it was then. */
export const billingCoupons = pgTable(
  'billing_coupons',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    couponId: uuid('coupon_id')
      .notNull()
      .references(() => coupons.id),
    code: text('code').notNull(),
    kind: text('kind').$type<'percent' | 'fixed'>().notNull(),
    percentBp: integer('percent_bp'),
    /** Off each month, for the whole business. */
    amountKobo: kobo('amount_kobo'),
    monthsLeft: integer('months_left').notNull(),
    /** The months of the period that runs now it gave its discount for: a station added then gets it too. */
    monthsInPeriod: integer('months_in_period').notNull().default(0),
    appliedBy: uuid('applied_by'),
    appliedAt: at('applied_at').notNull().defaultNow(),
  },
  (table) => [
    unique('billing_coupons_tenant_id_id_key').on(table.tenantId, table.id),
    unique('billing_coupons_once_key').on(table.tenantId, table.couponId),
    uniqueIndex('billing_coupons_one_in_use')
      .on(table.tenantId)
      .where(sql`months_left > 0`),
  ],
);

// ---- Platform tables (NON_TENANT_TABLES)

/** BIL-09: made by the platform admin. A business reads one only by typing its code. */
export const coupons = pgTable('coupons', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Capitals, digits and dashes. */
  code: text('code').notNull().unique(),
  kind: text('kind').$type<'percent' | 'fixed'>().notNull(),
  percentBp: integer('percent_bp'),
  amountKobo: kobo('amount_kobo'),
  months: integer('months').notNull(),
  /** null = no limit. */
  maxRedemptions: integer('max_redemptions'),
  redemptions: integer('redemptions').notNull().default(0),
  active: boolean('active').notNull().default(true),
  endsAt: at('ends_at'),
  createdAt: at('created_at').notNull().defaultNow(),
});

/** ADM-09: Dip Ledger's legal name, address, TIN and bank account. Empty until the admin enters them. */
export const platformSettings = pgTable('platform_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: at('updated_at').notNull().defaultNow(),
});

/** When the worker must next look at a tenant's subscription. Kept by triggers and by the worker. */
export const billingSchedule = pgTable(
  'billing_schedule',
  {
    tenantId: uuid('tenant_id').primaryKey(),
    nextAt: at('next_at').notNull().defaultNow(),
  },
  (table) => [index('billing_schedule_next_at_idx').on(table.nextAt)],
);

/** BIL-07: one row. Updated in the transaction that makes the invoice, so a rollback leaves no gap. */
export const billingInvoiceCounter = pgTable('billing_invoice_counter', {
  id: integer('id').primaryKey(),
  lastNumber: bigint('last_number', { mode: 'bigint' }).notNull(),
});

// ---- ADM-05, ADM-10 (ADR 0033): new terms reaching the businesses that are on older ones

/** One new version, or one move. Platform data; the worker carries it out business by business. Append-only. */
export const planRollouts = pgTable('plan_rollouts', {
  /** Carried out in this order. */
  seq: bigint('seq', { mode: 'bigint' }).primaryKey().generatedAlwaysAsIdentity(),
  mode: text('mode').$type<'renewal' | 'grandfather' | 'move'>().notNull(),
  /** ADM-10: only businesses on this version; null = every older version of the new one's plan. */
  fromVersionId: uuid('from_version_id').references(() => planVersions.id),
  toVersionId: uuid('to_version_id')
    .notNull()
    .references(() => planVersions.id),
  reason: text('reason').notNull(),
  createdBy: uuid('created_by').notNull(),
  createdAt: at('created_at').notNull().defaultNow(),
});

/** What a rollout means for one business: applied, waiting for its renewal, or nothing. One row for each. */
export const scheduledPlanChanges = pgTable(
  'scheduled_plan_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    rolloutSeq: bigint('rollout_seq', { mode: 'bigint' })
      .notNull()
      .references(() => planRollouts.seq),
    fromVersionId: uuid('from_version_id')
      .notNull()
      .references(() => planVersions.id),
    toVersionId: uuid('to_version_id')
      .notNull()
      .references(() => planVersions.id),
    /** replaced: a later change came before it, or the owner chose another plan. */
    status: text('status').$type<'pending' | 'applied' | 'kept' | 'replaced'>().notNull(),
    /** BR-SUB-08: when the owner was told; 30 days later the next renewal may apply it. */
    noticeAt: at('notice_at').notNull().defaultNow(),
    appliesFrom: at('applies_from'),
    settledAt: at('settled_at'),
  },
  (table) => [
    unique('scheduled_plan_changes_once').on(table.tenantId, table.rolloutSeq),
    uniqueIndex('scheduled_plan_changes_one_pending')
      .on(table.tenantId)
      .where(sql`status = 'pending'`),
  ],
);
