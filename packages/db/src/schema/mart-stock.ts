import { sql } from 'drizzle-orm';
import {
  bigint,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { products, productUnits } from './setup.js';
import { stations } from './staff.js';
import { tenants } from './tenants.js';

// Mart stock (P1.6, INV-02 to INV-13): suppliers and purchase orders. The stock itself stays in
// stock_ledger (mart.ts); its figures are worked out on read (ADR 0021).

const tenantId = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id);
const at = (name: string) => timestamp(name, { withTimezone: true });
const kobo = (name: string) => bigint(name, { mode: 'bigint' });

/**
 * INV-11: a supplier of the business, for every station. Its details can change; every change is audited,
 * the bank details with their old and new values. Bank details and payment terms are seen with
 * supplier.manage only. A supplier is archived, never removed.
 */
export const suppliers = pgTable(
  'suppliers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    name: text('name').notNull(),
    contactName: text('contact_name'),
    phone: text('phone'),
    email: text('email'),
    address: text('address'),
    /** INV-12: days from the invoice date to the due date; 0 is due on delivery. */
    paymentTermsDays: integer('payment_terms_days').notNull().default(0),
    bankName: text('bank_name'),
    bankAccountNumber: text('bank_account_number'),
    bankAccountName: text('bank_account_name'),
    archivedAt: at('archived_at'),
    createdBy: uuid('created_by').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (table) => [
    unique('suppliers_tenant_id_id_key').on(table.tenantId, table.id),
    uniqueIndex('suppliers_name_key')
      .on(table.tenantId, sql`lower(${table.name})`)
      .where(sql`${table.archivedAt} IS NULL`),
  ],
);

/**
 * INV-02: an order to a supplier for one station. Its lines never change: a wrong order is cancelled and
 * made again. Status: draft, sent, partly_received, received or cancelled; receipts (INV-03) move it on.
 */
export const purchaseOrders = pgTable(
  'purchase_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    supplierId: uuid('supplier_id').notNull(),
    /** The business's order number, 1, 2, 3…, shown as PO-00001. */
    orderNo: integer('order_no').notNull(),
    status: text('status').notNull().default('draft'),
    expectedOn: date('expected_on'),
    note: text('note'),
    createdBy: uuid('created_by').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
    sentAt: at('sent_at'),
    sentBy: uuid('sent_by'),
    cancelledAt: at('cancelled_at'),
    cancelledBy: uuid('cancelled_by'),
    cancelReason: text('cancel_reason'),
  },
  (table) => [
    unique('purchase_orders_order_no_key').on(table.tenantId, table.orderNo),
    unique('purchase_orders_tenant_id_station_id_id_key').on(
      table.tenantId,
      table.stationId,
      table.id,
    ),
    foreignKey({
      name: 'purchase_orders_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'purchase_orders_supplier_fk',
      columns: [table.tenantId, table.supplierId],
      foreignColumns: [suppliers.tenantId, suppliers.id],
    }),
    index('purchase_orders_station_status_idx').on(table.tenantId, table.stationId, table.status),
  ],
);

/** INV-02: one line of an order: item, unit, quantity and the agreed cost of one unit (with VAT). */
export const purchaseOrderLines = pgTable(
  'purchase_order_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    orderId: uuid('order_id').notNull(),
    lineNo: integer('line_no').notNull(),
    productId: uuid('product_id').notNull(),
    /** The pack ordered, or null for the item's base unit. */
    unitId: uuid('unit_id'),
    unitName: text('unit_name').notNull(),
    /** Thousandths of the base unit in one of `unit`: 1000 for the base unit itself. */
    factorMilli: kobo('factor_milli').notNull(),
    /** In `unit`, thousandths. */
    quantityMilli: kobo('quantity_milli').notNull(),
    /** Cost of one `unit`, what the business pays (VAT included). TODO(PRD-GAP) in ADR 0022. */
    unitCostKobo: kobo('unit_cost_kobo').notNull(),
  },
  (table) => [
    unique('purchase_order_lines_line_key').on(table.tenantId, table.orderId, table.lineNo),
    foreignKey({
      name: 'purchase_order_lines_order_fk',
      columns: [table.tenantId, table.stationId, table.orderId],
      foreignColumns: [purchaseOrders.tenantId, purchaseOrders.stationId, purchaseOrders.id],
    }),
    foreignKey({
      name: 'purchase_order_lines_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
    foreignKey({
      name: 'purchase_order_lines_unit_fk',
      columns: [table.tenantId, table.productId, table.unitId],
      foreignColumns: [productUnits.tenantId, productUnits.productId, productUnits.id],
    }),
  ],
);

/** INV-02: an order emailed to its supplier as a PDF. The worker sends each row once (ADR 0022). */
export const purchaseOrderEmails = pgTable(
  'purchase_order_emails',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    orderId: uuid('order_id').notNull(),
    email: text('email').notNull(),
    /** pending, sent or failed. */
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    sentAt: at('sent_at'),
    requestedAt: at('requested_at').notNull().defaultNow(),
    createdBy: uuid('created_by').notNull(),
  },
  (table) => [
    foreignKey({
      name: 'purchase_order_emails_order_fk',
      columns: [table.tenantId, table.stationId, table.orderId],
      foreignColumns: [purchaseOrders.tenantId, purchaseOrders.stationId, purchaseOrders.id],
    }),
    index('purchase_order_emails_status_idx').on(table.tenantId, table.status),
  ],
);
