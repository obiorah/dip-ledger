import { pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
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
