import { bigint, foreignKey, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { stations } from './staff.js';
import { tenants } from './tenants.js';

/**
 * NFR-22, SHF-01, SHF-13 (P1.4): a photo stored in object storage under its tenant's prefix, with its type
 * (domain DOCUMENT_TYPES) and the record it belongs to. A row is written once the file is stored and checked,
 * and never changes or goes away (hard rule 4; kept at least 24 months), so `size_bytes` summed is the
 * storage the tenant uses (storage_gb). Its id comes from the device, so a photo sent twice is stored once.
 */
export const documents = pgTable(
  'documents',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    stationId: uuid('station_id').notNull(),
    /** meter_photo, terminal_summary, dip_photo, expense_receipt (EXP1-06), write_off_photo (INV-07) or lodgement_slip (RPT-09). */
    docType: text('doc_type').notNull(),
    /** shift (a meter photo), terminal_total (its summary), dip, expense (a receipt), write_off or lodgement. */
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    /** SHF-01: the nozzle whose opening meter a meter photo shows. */
    nozzleId: uuid('nozzle_id'),
    /** The object's path inside the tenant's prefix. */
    objectPath: text('object_path').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'bigint' }).notNull(),
    createdBy: uuid('created_by').notNull(),
    /** null when sent from the back office. */
    deviceId: uuid('device_id'),
    storedAt: timestamp('stored_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'documents_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    index('documents_entity_idx').on(table.tenantId, table.entityType, table.entityId),
  ],
);
