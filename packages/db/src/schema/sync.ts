import {
  boolean,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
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
    /**
     * DEV-03: the staff member signed in when the change was made on the device: the audit actor.
     * null only on rows journaled before DEV-03.
     */
    createdBy: uuid('created_by'),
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
    // DEV-05: a record is created once. A second PUT of the same record id, under a new opId or from
    // another device, conflicts here while the first is applied or held, and is a duplicate. A
    // refused PUT leaves the index, so a corrected re-upload of the record can still apply.
    uniqueIndex('sync_uploads_record_put_key')
      .on(table.tenantId, table.tableName, table.recordId)
      .where(sql`${table.op} = 'PUT' AND ${table.status} IN ('applied', 'held')`),
    foreignKey({
      name: 'sync_uploads_device_fk',
      columns: [table.tenantId, table.deviceId],
      foreignColumns: [devices.tenantId, devices.id],
    }),
  ],
);

/**
 * BR-SUB-09 / BIL-08: the entitlements each device was given, one row each time they changed for it
 * (POST /sync/token hands them over). An upload for a feature the plan no longer has is applied and
 * flagged when it was made before the device was shown the removal, and refused after. Append-only.
 */
export const deviceEntitlementSyncs = pgTable(
  'device_entitlement_syncs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    deviceId: uuid('device_id').notNull(),
    /** The device's effective feature switches, as handed over. */
    features: jsonb('features').$type<Record<string, boolean>>().notNull(),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('device_entitlement_syncs_device_idx').on(table.tenantId, table.deviceId, table.syncedAt),
    foreignKey({
      name: 'device_entitlement_syncs_device_fk',
      columns: [table.tenantId, table.deviceId],
      foreignColumns: [devices.tenantId, devices.id],
    }),
  ],
);
