import {
  boolean,
  foreignKey,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { devices } from './staff.js';
import { tenants } from './tenants.js';

/**
 * DEV-02: every change a device uploads through POST /sync/upload, with what became of it. Makes
 * re-uploads no-ops (one row per device and opId), keeps records from a revoked device flagged and
 * held for review, and keeps the reason for every rejection (DEV-09: never dropped silently).
 */
export const syncUploads = pgTable(
  'sync_uploads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    deviceId: uuid('device_id').notNull(),
    opId: text('op_id').notNull(),
    op: text('op').notNull(),
    tableName: text('table_name').notNull(),
    recordId: text('record_id').notNull(),
    payload: jsonb('payload').notNull(),
    /** Device time the change was made (DEV-04 corrects for clock offset later). */
    clientCreatedAt: timestamp('client_created_at', { withTimezone: true }).notNull(),
    /** The signed-in staff member who uploaded it; null from a revoked device (no session). */
    userId: uuid('user_id'),
    /** applied, held or rejected. */
    status: text('status').notNull(),
    code: text('code'),
    reason: text('reason'),
    /** DEV-02: "from revoked device". */
    fromRevokedDevice: boolean('from_revoked_device').notNull().default(false),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('sync_uploads_device_op_key').on(table.tenantId, table.deviceId, table.opId),
    foreignKey({
      name: 'sync_uploads_device_fk',
      columns: [table.tenantId, table.deviceId],
      foreignColumns: [devices.tenantId, devices.id],
    }),
  ],
);
