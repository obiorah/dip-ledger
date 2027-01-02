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
  uniqueIndex,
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

/**
 * NFR-08 (ADR 0029): the whole business as one ZIP, asked for by an owner. Made and deleted as a report export is;
 * the row stays as the record of who asked.
 */
export const businessExports = pgTable(
  'business_exports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    requestedBy: uuid('requested_by').notNull(),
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
    // One at a time: it reads everything the business has.
    uniqueIndex('business_exports_one_pending')
      .on(table.tenantId)
      .where(sql`status = 'pending'`),
    index('business_exports_tenant_idx').on(table.tenantId, table.requestedAt),
    check('business_exports_status', sql`status IN ('pending', 'ready', 'failed', 'expired')`),
    check(
      'business_exports_ready',
      sql`status <> 'ready' OR (filename IS NOT NULL AND expires_at IS NOT NULL)`,
    ),
  ],
);
