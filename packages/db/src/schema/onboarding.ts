import { index, integer, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { tenants } from './tenants.js';

/** ONB-04: setup steps the owner put away. Whether a step is done is never stored: it is worked out. */
export const setupDismissals = pgTable(
  'setup_dismissals',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    step: text('step').notNull(),
    dismissedBy: uuid('dismissed_by').notNull(),
    dismissedAt: timestamp('dismissed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ name: 'setup_dismissals_pkey', columns: [table.tenantId, table.step] })],
);

/**
 * ONB-08: which of its first steps a business that signed up has reported to PostHog, and under what random id.
 * Made in the sign-up's transaction and nowhere else. Nothing here leaves but `anonymousId`, which says nothing
 * to anybody without this table.
 */
export const firstSteps = pgTable(
  'first_steps',
  {
    tenantId: uuid('tenant_id').primaryKey(),
    anonymousId: uuid('anonymous_id').notNull().unique().defaultRandom(),
    sent: text('sent').array().notNull().default([]),
    /** When to look again; null once every step is sent. */
    nextAt: timestamp('next_at', { withTimezone: true }).defaultNow(),
  },
  (table) => [index('first_steps_next_at_idx').on(table.nextAt)],
);

/**
 * ONB-05 (ADR 0034): the businesses made of sample data. It is the only thing that says so. A row comes only in the
 * transaction that makes the business, never changes, and goes only with the business itself (triggers in its migration).
 */
export const sampleTenants = pgTable('sample_tenants', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  /** One sample at a time for each owner. */
  ownerUserId: uuid('owner_user_id')
    .notNull()
    .unique()
    .references(() => users.id),
  /** The owner's real business, where it is written down who loaded and removed the sample. */
  realTenantId: uuid('real_tenant_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * ONB-05 (ADR 0034): samples the owner asked to remove, until nothing of them is left: first the rows, then the files. The
 * worker takes them up and tries again until it is done; then the row goes. Not called tenant_id, as the business itself is
 * gone while its files still wait.
 */
export const sampleRemovals = pgTable('sample_removals', {
  sampleId: uuid('sample_id').primaryKey(),
  ownerUserId: uuid('owner_user_id').notNull(),
  askedAt: timestamp('asked_at', { withTimezone: true }).notNull().defaultNow(),
  nextAt: timestamp('next_at', { withTimezone: true }).notNull().defaultNow(),
  tries: integer('tries').notNull().default(0),
  lastError: text('last_error'),
});
