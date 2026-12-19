import { index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/**
 * DEV-12 / ADM-09: the oldest station app version that may upload, with effective dates. Platform data,
 * the same for every tenant. Append-only: a change is a new row. The one in force is the latest row
 * already effective (see minimumAppVersionNow in the API).
 */
export const minAppVersions = pgTable(
  'min_app_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** major.minor.patch; null ends the minimum, so every version may upload. */
    version: text('version'),
    effectiveAt: timestamp('effective_at', { withTimezone: true }).notNull().defaultNow(),
    reason: text('reason').notNull(),
    /** The platform admin who made the change; null for the db:min-app-version command. */
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('min_app_versions_effective_at_idx').on(table.effectiveAt)],
);
