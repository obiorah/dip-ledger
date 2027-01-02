import {
  bigint,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { devices, stations } from './staff.js';
import { tenants } from './tenants.js';

/**
 * SHF-06, POS-06, POS-08, POS-09 (CTO, 2 Jan 2027): a record from a phone that names a manager who approved it with
 * their PIN, kept for that manager's list "Approved with your PIN". Append-only, as what they say about it is.
 */
export const pinApprovals = pgTable(
  'pin_approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    stationId: uuid('station_id').notNull(),
    deviceId: uuid('device_id').notNull(),
    /** fuel_void, shop_void, shop_return or shop_discount. */
    kind: text('kind').notNull(),
    tableName: text('table_name').notNull(),
    recordId: uuid('record_id').notNull(),
    amountKobo: bigint('amount_kobo', { mode: 'bigint' }).notNull(),
    about: text('about').notNull(),
    approverId: uuid('approver_id').notNull(),
    askedBy: uuid('asked_by').notNull(),
    /** By the phone's clock, and when the server received it. */
    approvedAt: timestamp('approved_at', { withTimezone: true }).notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    /** Why the person named could not have approved it; null when they could. */
    problem: text('problem'),
  },
  (table) => [
    unique('pin_approvals_tenant_id_id_key').on(table.tenantId, table.id),
    unique('pin_approvals_record_key').on(table.tenantId, table.tableName, table.recordId),
    index('pin_approvals_approver_idx').on(table.tenantId, table.approverId, table.receivedAt),
    foreignKey({
      name: 'pin_approvals_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'pin_approvals_device_fk',
      columns: [table.tenantId, table.deviceId],
      foreignColumns: [devices.tenantId, devices.id],
    }),
  ],
);

/** "This was not me", said once by the manager named. It changes no money by itself. */
export const pinApprovalDenials = pgTable(
  'pin_approval_denials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    approvalId: uuid('approval_id').notNull(),
    deniedBy: uuid('denied_by').notNull(),
    note: text('note'),
    deniedAt: timestamp('denied_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('pin_approval_denials_approval_key').on(table.tenantId, table.approvalId),
    foreignKey({
      name: 'pin_approval_denials_approval_fk',
      columns: [table.tenantId, table.approvalId],
      foreignColumns: [pinApprovals.tenantId, pinApprovals.id],
    }),
  ],
);
