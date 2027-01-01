import {
  boolean,
  foreignKey,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { addonVersions, platformAiCapVersions } from './addons.js';
import { planVersions } from './plans.js';
import { tenants } from './tenants.js';

// A tenant's subscription (BIL-04): which plan version it is on, which sets its entitlements (BIL-08).
// P1.1 creates it in the seed; sign-up, trials and Paystack drive it from P1.8.
export const subscriptions = pgTable(
  'subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .unique()
      .references(() => tenants.id),
    planVersionId: uuid('plan_version_id')
      .notNull()
      .references(() => planVersions.id),
    /** trialing, active, past_due, read_only or cancelled (BIL-04). */
    status: text('status')
      .$type<'trialing' | 'active' | 'past_due' | 'read_only' | 'cancelled'>()
      .notNull(),
    trialEndsAt: timestamp('trial_ends_at', { withTimezone: true }),
    currentPeriodEndsAt: timestamp('current_period_ends_at', { withTimezone: true }),
    currentPeriodStartedAt: timestamp('current_period_started_at', { withTimezone: true }),
    /** monthly, quarterly or annual (BIL-01); null until a plan is paid for. */
    billingInterval: text('billing_interval').$type<'monthly' | 'quarterly' | 'annual'>(),
    /** BIL-06: the stations this period is paid for; null until a plan is paid for. */
    paidStations: integer('paid_stations'),
    /** The day of the month it renews on, so 31 comes back after a shorter month. */
    anchorDay: integer('anchor_day'),
    /** BR-SUB-05: a downgrade or another interval, applied at the next renewal. */
    nextPlanVersionId: uuid('next_plan_version_id').references(() => planVersions.id),
    nextInterval: text('next_interval').$type<'monthly' | 'quarterly' | 'annual'>(),
    /** The owner cancelled: it ends with the period instead of renewing. */
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    /** ADM-04: a platform admin suspended the business: read-only, whatever it has paid. */
    suspendedAt: timestamp('suspended_at', { withTimezone: true }),
    suspendedReason: text('suspended_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique('subscriptions_tenant_id_id_key').on(table.tenantId, table.id)],
);

/**
 * BIL-11 / BIL-13: an add-on a tenant has bought on top of its plan. A source of entitlements
 * (BR-SUB-11) while active. Billing (P1.8) creates these and moves the period dates.
 */
export const subscriptionAddons = pgTable(
  'subscription_addons',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    subscriptionId: uuid('subscription_id').notNull(),
    addonVersionId: uuid('addon_version_id')
      .notNull()
      .references(() => addonVersions.id),
    /** active or cancelled. A cancellation takes effect at renewal (BR-SUB-05). */
    status: text('status').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    /** BR-SUB-08: the start of the current billing period, i.e. the last renewal; null before one. */
    currentPeriodStartedAt: timestamp('current_period_started_at', { withTimezone: true }),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'subscription_addons_subscription_fk',
      columns: [table.tenantId, table.subscriptionId],
      foreignColumns: [subscriptions.tenantId, subscriptions.id],
    }),
  ],
);

/**
 * BR-SUB-07, BR-SUB-08, ADM-12: what a business was told of a new version of an add-on it has, or of the
 * platform-wide AI cap, and when. Written once and never changed: the 30 days are counted from it.
 */
export const addonChangeNotices = pgTable(
  'addon_change_notices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    /** One of these two. */
    addonVersionId: uuid('addon_version_id').references(() => addonVersions.id),
    aiCapVersionId: uuid('ai_cap_version_id').references(() => platformAiCapVersions.id),
    /** now: it only adds, and counts at once. renewal: 30 days on. stays: the business keeps what it has. */
    outcome: text('outcome').$type<'now' | 'renewal' | 'stays'>().notNull(),
    noticedAt: timestamp('noticed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('addon_change_notices_version_once').on(table.tenantId, table.addonVersionId),
    unique('addon_change_notices_cap_once').on(table.tenantId, table.aiCapVersionId),
  ],
);
