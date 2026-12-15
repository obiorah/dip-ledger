import { pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { planVersions } from './plans.js';
import { tenants } from './tenants.js';

// A tenant's subscription (BIL-04): which plan version it is on, which sets its entitlements (BIL-08).
// P1.1 creates it in the seed; sign-up, trials and Paystack drive it from P1.8.
export const subscriptions = pgTable('subscriptions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .unique()
    .references(() => tenants.id),
  planVersionId: uuid('plan_version_id')
    .notNull()
    .references(() => planVersions.id),
  /** trialing, active, past_due, read_only or cancelled (BIL-04). */
  status: text('status').notNull(),
  trialEndsAt: timestamp('trial_ends_at', { withTimezone: true }),
  currentPeriodEndsAt: timestamp('current_period_ends_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
