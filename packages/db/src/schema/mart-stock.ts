import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { productCategories, products, productUnits } from './setup.js';
import { stations } from './staff.js';
import { tenants } from './tenants.js';

// Mart stock (P1.6, INV-02 to INV-13): suppliers, purchase orders and goods receipts. The stock itself stays in
// stock_ledger (mart.ts); its figures are derived from it (ADR 0021), and kept in the two tables at the end
// (ADR 0023).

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

/**
 * INV-03, INV-04: goods received at a station from a supplier, against an order or without one, made on a
 * phone (offline too) or in the back office; the id is the maker's. Status: `posted` (its lines are in the
 * stock ledger), `pending_approval` (a line is more than 10% above its order line: the goods wait on the
 * premises, not in stock), `rejected` (sent back, never in stock) or `reversed` (taken back whole with a
 * reason, ADR 0021). Only the status and who decided change.
 */
export const goodsReceipts = pgTable(
  'goods_receipts',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    supplierId: uuid('supplier_id').notNull(),
    orderId: uuid('order_id'),
    supplierInvoiceNo: text('supplier_invoice_no'),
    note: text('note'),
    status: text('status').notNull(),
    /** When the goods were received: the device's time (DEV-03). */
    receivedAt: at('received_at').notNull(),
    tradingDay: date('trading_day').notNull(),
    receivedBy: uuid('received_by').notNull(),
    deviceId: uuid('device_id'),
    createdAt: at('created_at').notNull().defaultNow(),
    decidedAt: at('decided_at'),
    decidedBy: uuid('decided_by'),
    decisionNote: text('decision_note'),
    reversedAt: at('reversed_at'),
    reversedBy: uuid('reversed_by'),
    reverseReason: text('reverse_reason'),
  },
  (table) => [
    unique('goods_receipts_tenant_id_station_id_id_key').on(
      table.tenantId,
      table.stationId,
      table.id,
    ),
    foreignKey({
      name: 'goods_receipts_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'goods_receipts_supplier_fk',
      columns: [table.tenantId, table.supplierId],
      foreignColumns: [suppliers.tenantId, suppliers.id],
    }),
    foreignKey({
      name: 'goods_receipts_order_fk',
      columns: [table.tenantId, table.stationId, table.orderId],
      foreignColumns: [purchaseOrders.tenantId, purchaseOrders.stationId, purchaseOrders.id],
    }),
    index('goods_receipts_station_status_idx').on(table.tenantId, table.stationId, table.status),
    index('goods_receipts_order_idx').on(table.tenantId, table.orderId),
  ],
);

/**
 * INV-03: one line of a receipt: item, unit, quantity and the cost of one unit as typed (VAT included),
 * with its batch and expiry for an item that tracks expiry (INV-09). Its base quantity and the cost of one
 * base unit (BR-MRT-01, BR-MRT-02: divided by the factor once, half-up) are kept as worked out on receipt.
 * INV-04: whether it was more than 10% above its order line, by quantity (with everything received on the
 * line before it) or by cost.
 */
export const goodsReceiptLines = pgTable(
  'goods_receipt_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    receiptId: uuid('receipt_id').notNull(),
    lineNo: integer('line_no').notNull(),
    orderLineId: uuid('order_line_id'),
    productId: uuid('product_id').notNull(),
    unitId: uuid('unit_id'),
    unitName: text('unit_name').notNull(),
    factorMilli: kobo('factor_milli').notNull(),
    quantityMilli: kobo('quantity_milli').notNull(),
    baseQuantityMilli: kobo('base_quantity_milli').notNull(),
    unitCostKobo: kobo('unit_cost_kobo').notNull(),
    costMillikobo: kobo('cost_millikobo').notNull(),
    batchNo: text('batch_no'),
    expiresOn: date('expires_on'),
    quantityOver: boolean('quantity_over').notNull().default(false),
    costOver: boolean('cost_over').notNull().default(false),
  },
  (table) => [
    unique('goods_receipt_lines_line_key').on(table.tenantId, table.receiptId, table.lineNo),
    foreignKey({
      name: 'goods_receipt_lines_receipt_fk',
      columns: [table.tenantId, table.stationId, table.receiptId],
      foreignColumns: [goodsReceipts.tenantId, goodsReceipts.stationId, goodsReceipts.id],
    }),
    foreignKey({
      name: 'goods_receipt_lines_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
    foreignKey({
      name: 'goods_receipt_lines_unit_fk',
      columns: [table.tenantId, table.productId, table.unitId],
      foreignColumns: [productUnits.tenantId, productUnits.productId, productUnits.id],
    }),
    index('goods_receipt_lines_order_line_idx').on(table.tenantId, table.orderLineId),
    index('goods_receipt_lines_product_idx').on(table.tenantId, table.productId),
  ],
);

/**
 * INV-05, INV-06, BR-MRT-05: a stock count at a station, full (every shop item) or cycle (a category or a
 * list), made in the back office or on a phone; the id is the maker's. `opening` marks the first count of a
 * station, which brings in the first stock at the cost typed (gap default). `double_count`: two people
 * count each item blind; `recount_differences`: an item whose count differs from the ledger is counted
 * again, blind. Status: `open` (counting), `pending_approval` (the differences are worth more than the
 * limit, or an item has no cost), `posted` (its lines are in the stock ledger), `rejected` or `cancelled`
 * (never in stock). Only the status and who moved it change.
 */
export const stockCounts = pgTable(
  'stock_counts',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    kind: text('kind').notNull(),
    opening: boolean('opening').notNull().default(false),
    categoryId: uuid('category_id'),
    doubleCount: boolean('double_count').notNull().default(false),
    recountDifferences: boolean('recount_differences').notNull().default(false),
    note: text('note'),
    status: text('status').notNull(),
    startedAt: at('started_at').notNull(),
    startedBy: uuid('started_by').notNull(),
    tradingDay: date('trading_day').notNull(),
    deviceId: uuid('device_id'),
    createdAt: at('created_at').notNull().defaultNow(),
    submittedAt: at('submitted_at'),
    submittedBy: uuid('submitted_by'),
    decidedAt: at('decided_at'),
    decidedBy: uuid('decided_by'),
    decisionNote: text('decision_note'),
    postedAt: at('posted_at'),
  },
  (table) => [
    unique('stock_counts_tenant_id_station_id_id_key').on(
      table.tenantId,
      table.stationId,
      table.id,
    ),
    foreignKey({
      name: 'stock_counts_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'stock_counts_category_fk',
      columns: [table.tenantId, table.categoryId],
      foreignColumns: [productCategories.tenantId, productCategories.id],
    }),
    index('stock_counts_station_status_idx').on(table.tenantId, table.stationId, table.status),
  ],
);

/**
 * INV-05: the items a count covers, fixed when it starts, with what the ledger said then (for the record
 * only: each line's difference is worked out at the moment it was counted, BR-MRT-05). Never changed.
 */
export const stockCountItems = pgTable(
  'stock_count_items',
  {
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    countId: uuid('count_id').notNull(),
    productId: uuid('product_id').notNull(),
    startOnHandMilli: kobo('start_on_hand_milli').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'stock_count_items_pkey',
      columns: [table.tenantId, table.countId, table.productId],
    }),
    foreignKey({
      name: 'stock_count_items_count_fk',
      columns: [table.tenantId, table.stationId, table.countId],
      foreignColumns: [stockCounts.tenantId, stockCounts.stationId, stockCounts.id],
    }),
    foreignKey({
      name: 'stock_count_items_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
  ],
);

/**
 * INV-06: one figure typed or scanned by one counter, in the item's base unit, with when it was counted
 * (the device's time). Round 1 is the count, round 2 a recount. A counter who counts an item again adds an
 * entry: their latest in a round is the one that stands. On an opening count, the cost of one base unit as
 * typed (VAT included). Never changed.
 */
export const stockCountEntries = pgTable(
  'stock_count_entries',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    countId: uuid('count_id').notNull(),
    productId: uuid('product_id').notNull(),
    round: integer('round').notNull(),
    countedMilli: kobo('counted_milli').notNull(),
    countedAt: at('counted_at').notNull(),
    countedBy: uuid('counted_by').notNull(),
    unitCostKobo: kobo('unit_cost_kobo'),
    deviceId: uuid('device_id'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'stock_count_entries_item_fk',
      columns: [table.tenantId, table.countId, table.productId],
      foreignColumns: [
        stockCountItems.tenantId,
        stockCountItems.countId,
        stockCountItems.productId,
      ],
    }),
    foreignKey({
      name: 'stock_count_entries_count_fk',
      columns: [table.tenantId, table.stationId, table.countId],
      foreignColumns: [stockCounts.tenantId, stockCounts.stationId, stockCounts.id],
    }),
    index('stock_count_entries_count_idx').on(table.tenantId, table.countId, table.productId),
  ],
);

/**
 * BR-MRT-05: a posted count's result for one item: the figure that stands, when it was counted, what the
 * ledger said for that moment when the count was posted, and the difference posted to the ledger (none when
 * it is zero). Its counted_at is what later entries are checked against (late count corrections). Written
 * when the count posts; never changed.
 */
export const stockCountLines = pgTable(
  'stock_count_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    countId: uuid('count_id').notNull(),
    productId: uuid('product_id').notNull(),
    countedMilli: kobo('counted_milli').notNull(),
    countedAt: at('counted_at').notNull(),
    systemMilli: kobo('system_milli').notNull(),
    differenceMilli: kobo('difference_milli').notNull(),
    /** The average cost of one base unit the difference was valued at; null is "Cost missing". */
    averageMillikobo: kobo('average_millikobo'),
    /** On an opening count: the cost of one base unit typed, which the stock enters at. */
    costMillikobo: kobo('cost_millikobo'),
  },
  (table) => [
    unique('stock_count_lines_item_key').on(table.tenantId, table.countId, table.productId),
    foreignKey({
      name: 'stock_count_lines_count_fk',
      columns: [table.tenantId, table.stationId, table.countId],
      foreignColumns: [stockCounts.tenantId, stockCounts.stationId, stockCounts.id],
    }),
    foreignKey({
      name: 'stock_count_lines_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
    index('stock_count_lines_item_idx').on(
      table.tenantId,
      table.stationId,
      table.productId,
      table.countedAt,
    ),
  ],
);

/**
 * INV-06, INV-07: a station's adjustment limit from a moment on, for counts and write-offs. Append-only, so
 * a count or write-off is judged by the limit in force when it was submitted (CTO, 29 Dec 2026). Only an
 * owner sets it, audited. With no row, the PRD's default (₦20,000).
 */
export const stockAdjustmentSettings = pgTable(
  'stock_adjustment_settings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    limitKobo: kobo('limit_kobo').notNull(),
    effectiveFrom: at('effective_from').notNull().defaultNow(),
    setBy: uuid('set_by').notNull(),
  },
  (table) => [
    foreignKey({
      name: 'stock_adjustment_settings_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    index('stock_adjustment_settings_station_idx').on(
      table.tenantId,
      table.stationId,
      table.effectiveFrom,
    ),
  ],
);

/**
 * INV-07: goods taken off stock with a reason (damaged, expired, internal use, theft, other), a note and an
 * optional photo (documents, entity `write_off`). It is `posted` at once when within the station's limit,
 * else `pending_approval` until a holder of stock.adjustment.approve who did not ask decides it (`posted` or
 * `rejected`). A posted write-off is a `write_off` entry dated when it was asked for, so a count in between
 * is corrected (BR-MRT-05). A damaged return (POS-09) becomes a write-off naming its return line: those goods
 * never came back into stock, so it records the loss and posts no entry. Only the status and who moved it
 * change.
 */
export const stockWriteOffs = pgTable(
  'stock_write_offs',
  {
    /** From the device or the back office (UUIDv7). */
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    productId: uuid('product_id').notNull(),
    /** In the item's base unit, thousandths, above zero. */
    quantityMilli: kobo('quantity_milli').notNull(),
    /** WRITE_OFF_REASONS in @dip-ledger/domain. */
    reason: text('reason').notNull(),
    note: text('note'),
    /** POS-09: the damaged return line it records; then it moves no stock. */
    returnLineId: uuid('return_line_id'),
    status: text('status').notNull(),
    requestedAt: at('requested_at').notNull(),
    requestedBy: uuid('requested_by').notNull(),
    tradingDay: date('trading_day').notNull(),
    deviceId: uuid('device_id'),
    /** The station's limit in force when it was asked for. */
    limitKobo: kobo('limit_kobo').notNull(),
    /** The average cost of one base unit when it was asked for; null is "Cost missing". */
    averageMillikobo: kobo('average_millikobo'),
    /** Its value at that average, half-up; null when the cost is missing. */
    valueKobo: kobo('value_kobo'),
    createdAt: at('created_at').notNull().defaultNow(),
    decidedAt: at('decided_at'),
    decidedBy: uuid('decided_by'),
    decisionNote: text('decision_note'),
    postedAt: at('posted_at'),
  },
  (table) => [
    unique('stock_write_offs_tenant_id_station_id_id_key').on(
      table.tenantId,
      table.stationId,
      table.id,
    ),
    foreignKey({
      name: 'stock_write_offs_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'stock_write_offs_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
    uniqueIndex('stock_write_offs_return_line_key')
      .on(table.tenantId, table.returnLineId)
      .where(sql`${table.returnLineId} IS NOT NULL`),
    index('stock_write_offs_station_status_idx').on(table.tenantId, table.stationId, table.status),
  ],
);

/**
 * BR-MRT-03, ADR 0037: whole drums opened at a station: the drum item goes down (`drum_out`) and the item it is sold
 * loose as goes up by its litres (`drum_in`), at the moment it was opened and worth the same. Append-only.
 */
export const stockDrumOpenings = pgTable(
  'stock_drum_openings',
  {
    /** From the device (UUIDv7). */
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    /** The drum item. */
    productId: uuid('product_id').notNull(),
    /** Whole drums, in thousandths of the drum item's base unit. */
    drumsMilli: kobo('drums_milli').notNull(),
    /** The item in litres, as the drum item was set up then. */
    intoProductId: uuid('into_product_id').notNull(),
    /** All the litres that came out, thousandths. */
    litresMilli: kobo('litres_milli').notNull(),
    note: text('note'),
    openedAt: at('opened_at').notNull(),
    openedBy: uuid('opened_by').notNull(),
    tradingDay: date('trading_day').notNull(),
    deviceId: uuid('device_id'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'stock_drum_openings_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'stock_drum_openings_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
    foreignKey({
      name: 'stock_drum_openings_into_fk',
      columns: [table.tenantId, table.intoProductId],
      foreignColumns: [products.tenantId, products.id],
    }),
    index('stock_drum_openings_product_idx').on(table.tenantId, table.productId),
  ],
);

/**
 * INV-10: shop stock sent from one station of the business to another. `station_id` is the sender, so the
 * sending station's rules and sync follow it; `to_station_id` receives. Stock leaves the sender when it is
 * sent (a `transfer_out` per line) and enters the receiver when it arrives (a `transfer_in` per arrival
 * line), at the sender's average cost when it left (ADR 0021, point 5). Its status changes once: sent, then
 * received or received with differences on arrival, or taken back by its sender while on the way.
 */
export const stockTransfers = pgTable(
  'stock_transfers',
  {
    /** From the device or the back office (UUIDv7). */
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    toStationId: uuid('to_station_id').notNull(),
    /** STOCK_TRANSFER_STATUSES in @dip-ledger/domain. */
    status: text('status').notNull(),
    note: text('note'),
    /** When it left: the device's time (DEV-03). */
    sentAt: at('sent_at').notNull(),
    sentBy: uuid('sent_by').notNull(),
    tradingDay: date('trading_day').notNull(),
    deviceId: uuid('device_id'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (table) => [
    unique('stock_transfers_tenant_id_id_key').on(table.tenantId, table.id),
    unique('stock_transfers_tenant_id_station_id_id_key').on(
      table.tenantId,
      table.stationId,
      table.id,
    ),
    foreignKey({
      name: 'stock_transfers_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'stock_transfers_to_station_fk',
      columns: [table.tenantId, table.toStationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    index('stock_transfers_station_status_idx').on(table.tenantId, table.stationId, table.status),
    index('stock_transfers_to_station_status_idx').on(
      table.tenantId,
      table.toStationId,
      table.status,
    ),
  ],
);

/** INV-10: one item of a transfer and how much left, in the item's base unit, thousandths. */
export const stockTransferLines = pgTable(
  'stock_transfer_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    /** The sender. */
    stationId: uuid('station_id').notNull(),
    transferId: uuid('transfer_id').notNull(),
    lineNo: integer('line_no').notNull(),
    productId: uuid('product_id').notNull(),
    quantityMilli: kobo('quantity_milli').notNull(),
  },
  (table) => [
    unique('stock_transfer_lines_tenant_id_id_key').on(table.tenantId, table.id),
    unique('stock_transfer_lines_transfer_line_no_key').on(
      table.tenantId,
      table.transferId,
      table.lineNo,
    ),
    unique('stock_transfer_lines_transfer_product_key').on(
      table.tenantId,
      table.transferId,
      table.productId,
    ),
    foreignKey({
      name: 'stock_transfer_lines_transfer_fk',
      columns: [table.tenantId, table.stationId, table.transferId],
      foreignColumns: [stockTransfers.tenantId, stockTransfers.stationId, stockTransfers.id],
    }),
    foreignKey({
      name: 'stock_transfer_lines_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
  ],
);

/**
 * INV-10: a transfer's arrival at the receiving station (`station_id`), once, with what came of each line.
 * From the receiver's phone or back office; dated when the goods arrived (DEV-03).
 */
export const stockTransferArrivals = pgTable(
  'stock_transfer_arrivals',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    /** The receiver. */
    stationId: uuid('station_id').notNull(),
    transferId: uuid('transfer_id').notNull(),
    note: text('note'),
    arrivedAt: at('arrived_at').notNull(),
    receivedBy: uuid('received_by').notNull(),
    tradingDay: date('trading_day').notNull(),
    deviceId: uuid('device_id'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (table) => [
    unique('stock_transfer_arrivals_tenant_id_id_key').on(table.tenantId, table.id),
    unique('stock_transfer_arrivals_transfer_key').on(table.tenantId, table.transferId),
    foreignKey({
      name: 'stock_transfer_arrivals_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'stock_transfer_arrivals_transfer_fk',
      columns: [table.tenantId, table.transferId],
      foreignColumns: [stockTransfers.tenantId, stockTransfers.id],
    }),
  ],
);

/**
 * INV-10 (CTO, 1 Jan 2027): a transfer sent by mistake, taken back by its sender (`station_id`) while still
 * on the way, once, with the reason. The goods come back to the sender as a `transfer_back` entry per line,
 * dated when it was taken back, at the cost they left with. Never changed.
 * TODO(PRD-GAP): the PRD names no way to cancel a transfer.
 */
export const stockTransferTakeBacks = pgTable(
  'stock_transfer_take_backs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    /** The sender. */
    stationId: uuid('station_id').notNull(),
    transferId: uuid('transfer_id').notNull(),
    reason: text('reason').notNull(),
    takenBackAt: at('taken_back_at').notNull(),
    takenBackBy: uuid('taken_back_by').notNull(),
    tradingDay: date('trading_day').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (table) => [
    unique('stock_transfer_take_backs_transfer_key').on(table.tenantId, table.transferId),
    foreignKey({
      name: 'stock_transfer_take_backs_transfer_fk',
      columns: [table.tenantId, table.stationId, table.transferId],
      foreignColumns: [stockTransfers.tenantId, stockTransfers.stationId, stockTransfers.id],
    }),
  ],
);

/** INV-10: how much of a transfer line arrived (zero to more than was sent), in its base unit. */
export const stockTransferArrivalLines = pgTable(
  'stock_transfer_arrival_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    /** The receiver. */
    stationId: uuid('station_id').notNull(),
    arrivalId: uuid('arrival_id').notNull(),
    transferLineId: uuid('transfer_line_id').notNull(),
    productId: uuid('product_id').notNull(),
    receivedMilli: kobo('received_milli').notNull(),
  },
  (table) => [
    unique('stock_transfer_arrival_lines_line_key').on(table.tenantId, table.transferLineId),
    foreignKey({
      name: 'stock_transfer_arrival_lines_arrival_fk',
      columns: [table.tenantId, table.arrivalId],
      foreignColumns: [stockTransferArrivals.tenantId, stockTransferArrivals.id],
    }),
    foreignKey({
      name: 'stock_transfer_arrival_lines_line_fk',
      columns: [table.tenantId, table.transferLineId],
      foreignColumns: [stockTransferLines.tenantId, stockTransferLines.id],
    }),
    foreignKey({
      name: 'stock_transfer_arrival_lines_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
  ],
);

/**
 * INV-12: a supplier's invoice, recorded from posted receipts of that supplier (supplier_invoice_receipts);
 * its amount is their value as received, with its charges and discounts (supplier_invoice_charges). Due on its date plus the supplier's payment terms, as they were
 * when it was recorded. Never changed: a wrong invoice is voided (supplier_invoice_voids) and recorded again.
 */
export const supplierInvoices = pgTable(
  'supplier_invoices',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    supplierId: uuid('supplier_id').notNull(),
    invoiceNo: text('invoice_no').notNull(),
    invoiceDate: date('invoice_date').notNull(),
    dueOn: date('due_on').notNull(),
    amountKobo: kobo('amount_kobo').notNull(),
    note: text('note'),
    createdBy: uuid('created_by').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (table) => [
    unique('supplier_invoices_tenant_id_id_key').on(table.tenantId, table.id),
    unique('supplier_invoices_supplier_id_key').on(table.tenantId, table.supplierId, table.id),
    foreignKey({
      name: 'supplier_invoices_supplier_fk',
      columns: [table.tenantId, table.supplierId],
      foreignColumns: [suppliers.tenantId, suppliers.id],
    }),
    index('supplier_invoices_supplier_idx').on(table.tenantId, table.supplierId),
  ],
);

/** INV-12: a receipt an invoice covers, with the receipt's value as received. Never changed. */
export const supplierInvoiceReceipts = pgTable(
  'supplier_invoice_receipts',
  {
    tenantId: tenantId(),
    invoiceId: uuid('invoice_id').notNull(),
    stationId: uuid('station_id').notNull(),
    receiptId: uuid('receipt_id').notNull(),
    amountKobo: kobo('amount_kobo').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'supplier_invoice_receipts_pkey',
      columns: [table.tenantId, table.invoiceId, table.receiptId],
    }),
    foreignKey({
      name: 'supplier_invoice_receipts_invoice_fk',
      columns: [table.tenantId, table.invoiceId],
      foreignColumns: [supplierInvoices.tenantId, supplierInvoices.id],
    }),
    foreignKey({
      name: 'supplier_invoice_receipts_receipt_fk',
      columns: [table.tenantId, table.stationId, table.receiptId],
      foreignColumns: [goodsReceipts.tenantId, goodsReceipts.stationId, goodsReceipts.id],
    }),
    index('supplier_invoice_receipts_receipt_idx').on(table.tenantId, table.receiptId),
  ],
);

/**
 * INV-12 (ADR 0017): what an invoice has besides its receipts: a delivery charge, another charge or a discount, each
 * with a note. The amount is above zero; the kind says which way it counts. Never changed.
 */
export const supplierInvoiceCharges = pgTable(
  'supplier_invoice_charges',
  {
    tenantId: tenantId(),
    invoiceId: uuid('invoice_id').notNull(),
    /** From 1, in the order typed. */
    lineNo: smallint('line_no').notNull(),
    kind: text('kind').notNull(),
    amountKobo: kobo('amount_kobo').notNull(),
    note: text('note').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'supplier_invoice_charges_pkey',
      columns: [table.tenantId, table.invoiceId, table.lineNo],
    }),
    foreignKey({
      name: 'supplier_invoice_charges_invoice_fk',
      columns: [table.tenantId, table.invoiceId],
      foreignColumns: [supplierInvoices.tenantId, supplierInvoices.id],
    }),
  ],
);

/** INV-12: an invoice taken back with a reason. Its receipts may then be invoiced again. Never changed. */
export const supplierInvoiceVoids = pgTable(
  'supplier_invoice_voids',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    invoiceId: uuid('invoice_id').notNull(),
    reason: text('reason').notNull(),
    voidedBy: uuid('voided_by').notNull(),
    voidedAt: at('voided_at').notNull().defaultNow(),
  },
  (table) => [
    unique('supplier_invoice_voids_invoice_key').on(table.tenantId, table.invoiceId),
    foreignKey({
      name: 'supplier_invoice_voids_invoice_fk',
      columns: [table.tenantId, table.invoiceId],
      foreignColumns: [supplierInvoices.tenantId, supplierInvoices.id],
    }),
  ],
);

/**
 * INV-12: money paid to a supplier by bank, cash or transfer, split over its invoices
 * (supplier_payment_allocations). Cash paid here does not touch a shift or a till (CTO default, 28 Dec 2026).
 * Never changed: a wrong payment is reversed (supplier_payment_reversals) and recorded again.
 */
export const supplierPayments = pgTable(
  'supplier_payments',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    supplierId: uuid('supplier_id').notNull(),
    paidOn: date('paid_on').notNull(),
    method: text('method').notNull(),
    amountKobo: kobo('amount_kobo').notNull(),
    reference: text('reference'),
    note: text('note'),
    createdBy: uuid('created_by').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (table) => [
    unique('supplier_payments_supplier_id_key').on(table.tenantId, table.supplierId, table.id),
    unique('supplier_payments_tenant_id_id_key').on(table.tenantId, table.id),
    foreignKey({
      name: 'supplier_payments_supplier_fk',
      columns: [table.tenantId, table.supplierId],
      foreignColumns: [suppliers.tenantId, suppliers.id],
    }),
    index('supplier_payments_supplier_idx').on(table.tenantId, table.supplierId),
  ],
);

/** INV-12: the part of a payment set against one invoice of the same supplier. Never changed. */
export const supplierPaymentAllocations = pgTable(
  'supplier_payment_allocations',
  {
    tenantId: tenantId(),
    supplierId: uuid('supplier_id').notNull(),
    paymentId: uuid('payment_id').notNull(),
    invoiceId: uuid('invoice_id').notNull(),
    amountKobo: kobo('amount_kobo').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'supplier_payment_allocations_pkey',
      columns: [table.tenantId, table.paymentId, table.invoiceId],
    }),
    foreignKey({
      name: 'supplier_payment_allocations_payment_fk',
      columns: [table.tenantId, table.supplierId, table.paymentId],
      foreignColumns: [supplierPayments.tenantId, supplierPayments.supplierId, supplierPayments.id],
    }),
    foreignKey({
      name: 'supplier_payment_allocations_invoice_fk',
      columns: [table.tenantId, table.supplierId, table.invoiceId],
      foreignColumns: [supplierInvoices.tenantId, supplierInvoices.supplierId, supplierInvoices.id],
    }),
    index('supplier_payment_allocations_invoice_idx').on(table.tenantId, table.invoiceId),
  ],
);

/** INV-12: a payment taken back with a reason; the invoices it paid are owed again. Never changed. */
export const supplierPaymentReversals = pgTable(
  'supplier_payment_reversals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    paymentId: uuid('payment_id').notNull(),
    reason: text('reason').notNull(),
    reversedBy: uuid('reversed_by').notNull(),
    reversedAt: at('reversed_at').notNull().defaultNow(),
  },
  (table) => [
    unique('supplier_payment_reversals_payment_key').on(table.tenantId, table.paymentId),
    foreignKey({
      name: 'supplier_payment_reversals_payment_fk',
      columns: [table.tenantId, table.paymentId],
      foreignColumns: [supplierPayments.tenantId, supplierPayments.id],
    }),
  ],
);

/**
 * ADR 0023: an item's running position at a station: what replaying its ledger gives now. Derived, never the
 * truth: `pnpm stock:rebuild` makes it again from stock_ledger. Updated in the transaction that posts, and
 * its row is what postings of the same item wait for. `stale` is set by a trigger on every new ledger entry
 * and cleared by the code that works the entry in, so a figure that misses an entry is never shown: whoever
 * reads a stale item first works it out again.
 */
export const stockPositions = pgTable(
  'stock_positions',
  {
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    productId: uuid('product_id').notNull(),
    onHandMilli: kobo('on_hand_milli')
      .notNull()
      .default(sql`0`),
    /** Null is "Cost missing". */
    averageMillikobo: kobo('average_millikobo'),
    /** The entry it is as of, the last one in the order they count, and when that counts. */
    lastEntryId: uuid('last_entry_id'),
    lastCountsAt: at('last_counts_at'),
    stale: boolean('stale').notNull().default(true),
  },
  (table) => [
    primaryKey({
      name: 'stock_positions_pkey',
      columns: [table.tenantId, table.productId, table.stationId],
    }),
    foreignKey({
      name: 'stock_positions_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'stock_positions_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
    index('stock_positions_station_idx').on(table.tenantId, table.stationId),
    index('stock_positions_stale_idx')
      .on(table.tenantId, table.stationId)
      .where(sql`${table.stale}`),
  ],
);

/**
 * ADR 0023: one row per stock-ledger entry: when it counts, what it moved and at what cost, and the
 * station's position in the item after it. The position at any past moment is the last row up to then, so a
 * past valuation, a count line and a month's margin replay nothing. Derived like stock_positions; a late
 * entry, a late cost or a reversal rewrites the rows from its moment on.
 */
export const stockEntryPositions = pgTable(
  'stock_entry_positions',
  {
    /** The stock_ledger entry. */
    entryId: uuid('entry_id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    productId: uuid('product_id').notNull(),
    /** ADR 0021: a reversal at its original's time; what a transfer brings, not before it left. */
    countsAt: at('counts_at').notNull(),
    /** The order at the same moment (stockTieRank), then entry_id. */
    tieRank: smallint('tie_rank').notNull(),
    onHandMilli: kobo('on_hand_milli').notNull(),
    averageMillikobo: kobo('average_millikobo'),
    /** The cost of one base unit it moved at; null is "Cost missing", or an entry that did not happen. */
    unitCostMillikobo: kobo('unit_cost_millikobo'),
    /** False on a reversed entry and its reversal. */
    happened: boolean('happened').notNull(),
    /** What it moved at that cost, signed; null when the cost is missing. */
    valueKobo: kobo('value_kobo'),
    /** The rest of the change in stock value: opening + values + these = closing, exactly. */
    revaluedKobo: kobo('revalued_kobo').notNull(),
  },
  (table) => [
    foreignKey({
      name: 'stock_entry_positions_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'stock_entry_positions_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
    index('stock_entry_positions_item_idx').on(
      table.tenantId,
      table.stationId,
      table.productId,
      table.countsAt,
      table.tieRank,
      table.entryId,
    ),
  ],
);
