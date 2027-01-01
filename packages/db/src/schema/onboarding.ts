import { index, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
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
