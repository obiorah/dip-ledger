import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { stations } from './staff.js';
import { tenants } from './tenants.js';

const at = (name: string) => timestamp(name, { withTimezone: true });

/**
 * RPT-12: an export too big to make while the person waits. The worker makes the file, puts it in object storage
 * and emails its page; after `expires_at` the file is deleted and the row stays as the record of who asked.
 */
export const reportExports = pgTable(
  'report_exports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    requestedBy: uuid('requested_by').notNull(),
    reportKey: text('report_key').notNull(),
    /** Null: every station the person may open. */
    stationId: uuid('station_id'),
    fromDay: date('from_day').notNull(),
    toDay: date('to_day').notNull(),
    format: text('format').notNull(),
    /** pending, ready, failed or expired (the file is gone). */
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    /** The name the browser saves it under. */
    filename: text('filename'),
    requestedAt: at('requested_at').notNull().defaultNow(),
    readyAt: at('ready_at'),
    expiresAt: at('expires_at'),
  },
  (table) => [
    foreignKey({
      name: 'report_exports_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    index('report_exports_status_idx').on(table.tenantId, table.status),
    check('report_exports_format', sql`format IN ('xlsx', 'pdf')`),
    check('report_exports_status', sql`status IN ('pending', 'ready', 'failed', 'expired')`),
    check('report_exports_days', sql`from_day <= to_day`),
    check(
      'report_exports_ready',
      sql`status <> 'ready' OR (filename IS NOT NULL AND expires_at IS NOT NULL)`,
    ),
  ],
);
