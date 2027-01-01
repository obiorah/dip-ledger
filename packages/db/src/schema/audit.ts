import { bigint, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './tenants.js';

// PLT-11 / PLT-12: the audit log. Append-only: app_user has INSERT and SELECT only, and a trigger
// refuses UPDATE and DELETE for every role. Entries are written in the same transaction as the change.
export const auditLog = pgTable(
  'audit_log',
  {
    /** Also gives a stable order for entries written in the same instant. */
    seq: bigint('seq', { mode: 'bigint' }).primaryKey().generatedAlwaysAsIdentity(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    /** null when the system did it (jobs, webhooks). */
    userId: uuid('user_id'),
    deviceId: uuid('device_id'),
    /**
     * DEV-03: for a record made offline, the staff member signed in when it was uploaded. user_id is
     * whoever made it. null when it was not uploaded from a queue.
     */
    uploadedBy: uuid('uploaded_by'),
    /** For filtering by station (PLT-13) and limiting a station manager to their stations. */
    stationId: uuid('station_id'),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    before: jsonb('before'),
    after: jsonb('after'),
    reason: text('reason'),
    serverAt: timestamp('server_at', { withTimezone: true }).notNull().defaultNow(),
    /** When the device says it happened, for records made offline. */
    deviceAt: timestamp('device_at', { withTimezone: true }),
  },
  (table) => [
    index('audit_log_tenant_id_server_at_idx').on(table.tenantId, table.serverAt),
    // ADR 0028: the last change of one kind before a moment, which every shop sale a phone uploads asks for (the till
    // limits then).
    index('audit_log_action_idx').on(table.tenantId, table.action, table.serverAt),
    // DEV-03, ADR 0028: whether a person has used a device, asked with every change a phone uploads for somebody who is
    // not signed in.
    index('audit_log_device_person_idx').on(table.tenantId, table.deviceId, table.userId),
  ],
);
