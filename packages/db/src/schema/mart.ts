import { sql } from 'drizzle-orm';
import {
  bigint,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { products, productUnits } from './setup.js';
import { shifts } from './shifts.js';
import { memberships, stations } from './staff.js';
import { tenants } from './tenants.js';

// The mart till (POS-01 to POS-14) and the stock ledger (INV-01). Devices create tills, sales, voids,
// returns and closings offline, so their ids and `*_at` times come from the device (its server-corrected
// time, DEV-04) and `received_at` from the server (POS-14). Sales, voids, returns and stock entries are
// append-only (hard rule 4).

const tenantId = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id);
const at = (name: string) => timestamp(name, { withTimezone: true });
const kobo = (name: string) => bigint(name, { mode: 'bigint' });

/**
 * BR-MRT-06: the VAT rate, platform data with a start date. A rate is in basis points: 750 is 7.5%.
 * Append-only: a new rate is a new row with a later effective time.
 */
export const vatRates = pgTable(
  'vat_rates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    rateBp: integer('rate_bp').notNull(),
    effectiveAt: at('effective_at').notNull(),
    reason: text('reason').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (table) => [unique('vat_rates_effective_at_key').on(table.effectiveAt)],
);

/** POS-01: one cashier's till on one device, from its opening float to its close (POS-11). */
export const tillSessions = pgTable(
  'till_sessions',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    cashierId: uuid('cashier_id').notNull(),
    /** The cashier's name when it opened, set by the server, for a report on a device. */
    cashierName: text('cashier_name'),
    openingFloatKobo: kobo('opening_float_kobo').notNull(),
    /** open, pending_approval (a difference waits for a decision) or closed. */
    status: text('status').notNull().default('open'),
    openedAt: at('opened_at').notNull(),
    /** BR-NUM-04: the trading day in which the till opened. */
    tradingDay: date('trading_day').notNull(),
    createdBy: uuid('created_by').notNull(),
    deviceId: uuid('device_id').notNull(),
    receivedAt: at('received_at').notNull().defaultNow(),
    /** Set when devices no longer need a closed till and its sales; only their download depends on it. */
    offDeviceAt: at('off_device_at'),
    /**
     * POS-12: the attendant's shift a forecourt till sells for, from the shift screen. Its cash is counted
     * with the shift's, so it has no count of its own. Null for a mart till.
     */
    shiftId: uuid('shift_id'),
  },
  (table) => [
    unique('till_sessions_tenant_id_station_id_id_key').on(
      table.tenantId,
      table.stationId,
      table.id,
    ),
    // POS-01: one till per cashier per device at a time.
    uniqueIndex('till_sessions_one_open_key')
      .on(table.tenantId, table.cashierId, table.deviceId)
      .where(sql`${table.status} <> 'closed' AND ${table.shiftId} IS NULL`),
    // POS-12: one forecourt till per shift and device, so a second phone in the shift sells too.
    uniqueIndex('till_sessions_shift_key')
      .on(table.tenantId, table.shiftId, table.deviceId)
      .where(sql`${table.shiftId} IS NOT NULL`),
    foreignKey({
      name: 'till_sessions_shift_fk',
      columns: [table.tenantId, table.stationId, table.shiftId],
      foreignColumns: [shifts.tenantId, shifts.stationId, shifts.id],
    }),
    foreignKey({
      name: 'till_sessions_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'till_sessions_cashier_fk',
      columns: [table.tenantId, table.cashierId],
      foreignColumns: [memberships.tenantId, memberships.userId],
    }),
    index('till_sessions_station_day_idx').on(table.tenantId, table.stationId, table.tradingDay),
  ],
);

/**
 * POS-08: one mart sale. Its lines and payments are uploaded with it and kept in their own tables. The
 * receipt number is made on the device: station code, device code and the device's own sequence.
 */
export const martSales = pgTable(
  'mart_sales',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    tillSessionId: uuid('till_session_id').notNull(),
    receiptNo: text('receipt_no').notNull(),
    receiptSeq: integer('receipt_seq').notNull(),
    /** Phase 2: a customer account. Null for a walk-in customer. */
    customerId: uuid('customer_id'),
    /** Before any discount, VAT included. */
    grossKobo: kobo('gross_kobo').notNull(),
    /** Every line and sale discount, promotions included. */
    discountKobo: kobo('discount_kobo').notNull(),
    /** What the customer paid: gross − discount. */
    totalKobo: kobo('total_kobo').notNull(),
    /** BR-MRT-06: the sum of the lines' VAT. */
    vatKobo: kobo('vat_kobo').notNull(),
    /** POS-06: the sale discount as given, before it is shared over the lines. */
    saleDiscountKobo: kobo('sale_discount_kobo')
      .notNull()
      .default(sql`0`),
    /** POS-06: the manager whose PIN allowed a discount above the cashier's limit. */
    approvedBy: uuid('approved_by'),
    soldAt: at('sold_at').notNull(),
    tradingDay: date('trading_day').notNull(),
    createdBy: uuid('created_by').notNull(),
    deviceId: uuid('device_id').notNull(),
    receivedAt: at('received_at').notNull().defaultNow(),
  },
  (table) => [
    unique('mart_sales_tenant_id_station_id_id_key').on(table.tenantId, table.stationId, table.id),
    // POS-08: unique in the business.
    unique('mart_sales_receipt_no_key').on(table.tenantId, table.receiptNo),
    unique('mart_sales_device_seq_key').on(table.tenantId, table.deviceId, table.receiptSeq),
    foreignKey({
      name: 'mart_sales_till_fk',
      columns: [table.tenantId, table.stationId, table.tillSessionId],
      foreignColumns: [tillSessions.tenantId, tillSessions.stationId, tillSessions.id],
    }),
    index('mart_sales_till_idx').on(table.tenantId, table.tillSessionId),
    index('mart_sales_station_day_idx').on(table.tenantId, table.stationId, table.tradingDay),
  ],
);

/**
 * POS-03, BR-MRT-02, BR-MRT-06: one line of a sale, as it was charged. The unit and its factor, the price
 * and where it came from, the discount and the VAT are kept as they were at the sale.
 */
export const martSaleLines = pgTable(
  'mart_sale_lines',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    /** The sale's till, so a device's sync stream finds the row without a nested query. */
    tillSessionId: uuid('till_session_id').notNull(),
    saleId: uuid('sale_id').notNull(),
    lineNo: integer('line_no').notNull(),
    productId: uuid('product_id').notNull(),
    /** The pack sold, or null for the item's base unit. */
    unitId: uuid('unit_id'),
    unitName: text('unit_name').notNull(),
    /** Thousandths of the base unit in one of `unit`: 1000 for the base unit itself. */
    factorMilli: kobo('factor_milli').notNull(),
    /** In `unit`, thousandths. */
    quantityMilli: kobo('quantity_milli').notNull(),
    /** In the item's base unit, thousandths: what the stock ledger moves. */
    baseQuantityMilli: kobo('base_quantity_milli').notNull(),
    unitPriceKobo: kobo('unit_price_kobo').notNull(),
    /** retail, customer_group, customer, quote or manual (docs/ARCHITECTURE.md). */
    priceSource: text('price_source').notNull(),
    /** Phase 2: the customer whose price applied. */
    customerId: uuid('customer_id'),
    /** quantity × price, rounded once. */
    grossKobo: kobo('gross_kobo').notNull(),
    lineDiscountKobo: kobo('line_discount_kobo').notNull(),
    /** This line's share of the sale discount. */
    saleDiscountKobo: kobo('sale_discount_kobo').notNull(),
    netKobo: kobo('net_kobo').notNull(),
    /** The item's VAT status at the sale: standard, zero_rated or exempt. */
    vatStatus: text('vat_status').notNull(),
    /** 0 when zero-rated or exempt. */
    vatRateBp: integer('vat_rate_bp').notNull(),
    vatKobo: kobo('vat_kobo').notNull(),
    promotionId: uuid('promotion_id'),
    /**
     * POS-06: the fuel sale a free item was given with. Each gives one at most, but two offline phones
     * may both give one: the second sale is kept and listed for the managers, so this is not unique.
     */
    fuelSaleId: uuid('fuel_sale_id'),
    /** The server's price in force at sold_at, when it differs from the price charged. */
    priceInForceKobo: kobo('price_in_force_kobo'),
  },
  (table) => [
    unique('mart_sale_lines_line_key').on(table.tenantId, table.saleId, table.lineNo),
    unique('mart_sale_lines_tenant_id_station_id_id_key').on(
      table.tenantId,
      table.stationId,
      table.saleId,
      table.id,
    ),
    index('mart_sale_lines_fuel_sale_idx')
      .on(table.tenantId, table.fuelSaleId)
      .where(sql`${table.fuelSaleId} IS NOT NULL`),
    foreignKey({
      name: 'mart_sale_lines_sale_fk',
      columns: [table.tenantId, table.stationId, table.saleId],
      foreignColumns: [martSales.tenantId, martSales.stationId, martSales.id],
    }),
    foreignKey({
      name: 'mart_sale_lines_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
    foreignKey({
      name: 'mart_sale_lines_unit_fk',
      columns: [table.tenantId, table.productId, table.unitId],
      foreignColumns: [productUnits.tenantId, productUnits.productId, productUnits.id],
    }),
    index('mart_sale_lines_product_idx').on(table.tenantId, table.productId),
  ],
);

/** POS-05: one payment of a sale. Cash records what was handed over and the change. */
export const martSalePayments = pgTable(
  'mart_sale_payments',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    /** The sale's till, so a device's sync stream finds the row without a nested query. */
    tillSessionId: uuid('till_session_id').notNull(),
    saleId: uuid('sale_id').notNull(),
    /** cash, card or transfer (customer account in Phase 2). */
    method: text('method').notNull(),
    amountKobo: kobo('amount_kobo').notNull(),
    tenderedKobo: kobo('tendered_kobo'),
    changeKobo: kobo('change_kobo'),
    reference: text('reference'),
  },
  (table) => [
    foreignKey({
      name: 'mart_sale_payments_sale_fk',
      columns: [table.tenantId, table.stationId, table.saleId],
      foreignColumns: [martSales.tenantId, martSales.stationId, martSales.id],
    }),
    index('mart_sale_payments_sale_idx').on(table.tenantId, table.saleId),
  ],
);

/** POS-09: the reversing entry of a whole sale in its own open till. At most one per sale. */
export const martSaleVoids = pgTable(
  'mart_sale_voids',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    tillSessionId: uuid('till_session_id').notNull(),
    saleId: uuid('sale_id').notNull(),
    reason: text('reason').notNull(),
    note: text('note'),
    createdBy: uuid('created_by').notNull(),
    /** The manager whose PIN allowed it; null when the person voiding may do it themselves. */
    approvedBy: uuid('approved_by'),
    voidedAt: at('voided_at').notNull(),
    deviceId: uuid('device_id').notNull(),
    receivedAt: at('received_at').notNull().defaultNow(),
  },
  (table) => [
    unique('mart_sale_voids_sale_key').on(table.tenantId, table.saleId),
    foreignKey({
      name: 'mart_sale_voids_sale_fk',
      columns: [table.tenantId, table.stationId, table.saleId],
      foreignColumns: [martSales.tenantId, martSales.stationId, martSales.id],
    }),
    foreignKey({
      name: 'mart_sale_voids_till_fk',
      columns: [table.tenantId, table.stationId, table.tillSessionId],
      foreignColumns: [tillSessions.tenantId, tillSessions.stationId, tillSessions.id],
    }),
  ],
);

/**
 * POS-09: goods brought back against a receipt, refunded from the till that took them back. Its lines
 * are uploaded with it. Partial: a sale may have several returns, never more than was sold.
 */
export const martReturns = pgTable(
  'mart_returns',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    tillSessionId: uuid('till_session_id').notNull(),
    saleId: uuid('sale_id').notNull(),
    reason: text('reason').notNull(),
    note: text('note'),
    /** cash, or one of the sale's own methods. */
    refundMethod: text('refund_method').notNull(),
    refundKobo: kobo('refund_kobo').notNull(),
    vatKobo: kobo('vat_kobo').notNull(),
    createdBy: uuid('created_by').notNull(),
    /** The manager whose PIN allowed a refund above the cashier's limit. */
    approvedBy: uuid('approved_by'),
    returnedAt: at('returned_at').notNull(),
    tradingDay: date('trading_day').notNull(),
    deviceId: uuid('device_id').notNull(),
    receivedAt: at('received_at').notNull().defaultNow(),
  },
  (table) => [
    unique('mart_returns_tenant_id_station_id_id_key').on(
      table.tenantId,
      table.stationId,
      table.id,
    ),
    // The original sale may be at another station of the business; only its tenant has to match.
    foreignKey({
      name: 'mart_returns_till_fk',
      columns: [table.tenantId, table.stationId, table.tillSessionId],
      foreignColumns: [tillSessions.tenantId, tillSessions.stationId, tillSessions.id],
    }),
    index('mart_returns_sale_idx').on(table.tenantId, table.saleId),
    index('mart_returns_till_idx').on(table.tenantId, table.tillSessionId),
  ],
);

/** POS-09: one returned line. A damaged item does not go back into stock; it waits for a write-off. */
export const martReturnLines = pgTable(
  'mart_return_lines',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    /** The sale's till, so a device's sync stream finds the row without a nested query. */
    tillSessionId: uuid('till_session_id').notNull(),
    returnId: uuid('return_id').notNull(),
    saleLineId: uuid('sale_line_id').notNull(),
    productId: uuid('product_id').notNull(),
    /** In the sale line's unit, thousandths. */
    quantityMilli: kobo('quantity_milli').notNull(),
    baseQuantityMilli: kobo('base_quantity_milli').notNull(),
    refundKobo: kobo('refund_kobo').notNull(),
    vatKobo: kobo('vat_kobo').notNull(),
    /** saleable or damaged. */
    condition: text('condition').notNull(),
  },
  (table) => [
    foreignKey({
      name: 'mart_return_lines_return_fk',
      columns: [table.tenantId, table.stationId, table.returnId],
      foreignColumns: [martReturns.tenantId, martReturns.stationId, martReturns.id],
    }),
    foreignKey({
      name: 'mart_return_lines_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
    index('mart_return_lines_sale_line_idx').on(table.tenantId, table.saleLineId),
  ],
);

/**
 * POS-11, BR-MRT-04: a cash count at a till's close and the difference it made. A count sent back for a
 * recount is followed by the next attempt.
 */
export const tillClosings = pgTable(
  'till_closings',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    tillSessionId: uuid('till_session_id').notNull(),
    attempt: integer('attempt').notNull(),
    /** BR-MRT-04: as the server works them out from the till's sales, voids and returns. */
    cashSalesKobo: kobo('cash_sales_kobo').notNull(),
    cashRefundsKobo: kobo('cash_refunds_kobo').notNull(),
    /** P1.6: expenses paid from the till. 0 until then. */
    pettyCashKobo: kobo('petty_cash_kobo').notNull(),
    openingFloatKobo: kobo('opening_float_kobo').notNull(),
    cardKobo: kobo('card_kobo').notNull(),
    transferKobo: kobo('transfer_kobo').notNull(),
    expectedCashKobo: kobo('expected_cash_kobo').notNull(),
    declaredCashKobo: kobo('declared_cash_kobo').notNull(),
    /** How many of each note and the coins in kobo, when counted that way. */
    cashCount: jsonb('cash_count'),
    varianceKobo: kobo('variance_kobo').notNull(),
    /** automatic, manager or owner: who had to accept it under the settings of that moment. */
    band: text('band').notNull(),
    closedAt: at('closed_at').notNull(),
    createdBy: uuid('created_by').notNull(),
    deviceId: uuid('device_id').notNull(),
    receivedAt: at('received_at').notNull().defaultNow(),
  },
  (table) => [
    unique('till_closings_attempt_key').on(table.tenantId, table.tillSessionId, table.attempt),
    unique('till_closings_tenant_id_station_id_id_key').on(
      table.tenantId,
      table.stationId,
      table.tillSessionId,
      table.id,
    ),
    foreignKey({
      name: 'till_closings_till_fk',
      columns: [table.tenantId, table.stationId, table.tillSessionId],
      foreignColumns: [tillSessions.tenantId, tillSessions.stationId, tillSessions.id],
    }),
  ],
);

/**
 * PRD-GAPS No. 112 (ADR 0038): a card terminal's total as the cashier enters it at the close of a shop till, or a
 * manager later. Ledger: a total is corrected by another entry for the same label, with its reason.
 */
export const tillTerminalTotals = pgTable(
  'till_terminal_totals',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    tillSessionId: uuid('till_session_id').notNull(),
    label: text('label').notNull(),
    totalKobo: kobo('total_kobo').notNull(),
    /** Why it replaces an earlier total. */
    reason: text('reason'),
    enteredAt: at('entered_at').notNull(),
    createdBy: uuid('created_by').notNull(),
    /** null when entered in the back office. */
    deviceId: uuid('device_id'),
    receivedAt: at('received_at').notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'till_terminal_totals_till_fk',
      columns: [table.tenantId, table.stationId, table.tillSessionId],
      foreignColumns: [tillSessions.tenantId, tillSessions.stationId, tillSessions.id],
    }),
    index('till_terminal_totals_till_idx').on(table.tenantId, table.tillSessionId),
  ],
);

/** POS-11: a till difference accepted or sent back. At most one per closing. */
export const tillDecisions = pgTable(
  'till_decisions',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    tillSessionId: uuid('till_session_id').notNull(),
    closingId: uuid('closing_id').notNull(),
    /** accept or recount. */
    decision: text('decision').notNull(),
    comment: text('comment').notNull(),
    decidedBy: uuid('decided_by').notNull(),
    decidedByName: text('decided_by_name'),
    decidedAt: at('decided_at').notNull(),
    /** null when decided in the back office. */
    deviceId: uuid('device_id'),
    receivedAt: at('received_at').notNull().defaultNow(),
  },
  (table) => [
    unique('till_decisions_closing_key').on(table.tenantId, table.closingId),
    foreignKey({
      name: 'till_decisions_closing_fk',
      columns: [table.tenantId, table.stationId, table.tillSessionId, table.closingId],
      foreignColumns: [
        tillClosings.tenantId,
        tillClosings.stationId,
        tillClosings.tillSessionId,
        tillClosings.id,
      ],
    }),
  ],
);

/**
 * INV-01, BR-MRT-02: every movement of mart stock, in the item's base unit (thousandths), signed: a sale
 * is negative, a return of a saleable item positive. Append-only; stock may go below zero.
 */
export const stockLedger = pgTable(
  'stock_ledger',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    productId: uuid('product_id').notNull(),
    quantityMilli: kobo('quantity_milli').notNull(),
    /** STOCK_ENTRY_TYPES in @dip-ledger/domain: sale, sale_void, return, receipt, opening, count, count_correction, reversal and the rest. */
    entryType: text('entry_type').notNull(),
    /** The record that moved it: a mart_sale_lines, mart_return_lines, goods_receipt_lines or stock_count_lines id, or for a count correction the late stock_ledger entry. */
    sourceId: uuid('source_id').notNull(),
    /** On a `reversal`: the entry it takes back whole, which it counts at the time of (ADR 0021). */
    reversesId: uuid('reverses_id'),
    /**
     * On `opening`, `count` and `count_correction`: the stock_count_lines row. A count correction's source is
     * the late entry it answers (BR-MRT-05), and it counts at the line's time.
     */
    countLineId: uuid('count_line_id'),
    occurredAt: at('occurred_at').notNull(),
    tradingDay: date('trading_day').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (table) => [
    unique('stock_ledger_source_key').on(table.tenantId, table.entryType, table.sourceId),
    foreignKey({
      name: 'stock_ledger_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'stock_ledger_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
    index('stock_ledger_item_idx').on(table.tenantId, table.stationId, table.productId),
  ],
);

/** POS-02: up to 48 quick keys per station, 12 to a page. */
export const quickKeys = pgTable(
  'quick_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    page: integer('page').notNull(),
    position: integer('position').notNull(),
    productId: uuid('product_id').notNull(),
    /** The pack the key sells, or null for the base unit. */
    unitId: uuid('unit_id'),
    createdBy: uuid('created_by').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (table) => [
    unique('quick_keys_place_key').on(table.tenantId, table.stationId, table.page, table.position),
    foreignKey({
      name: 'quick_keys_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'quick_keys_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
    foreignKey({
      name: 'quick_keys_unit_fk',
      columns: [table.tenantId, table.productId, table.unitId],
      foreignColumns: [productUnits.tenantId, productUnits.productId, productUnits.id],
    }),
  ],
);

/**
 * POS-06: a promotion at a station, between two times. buy_x_get_y: buying `buy_quantity` of the item
 * gives `free_quantity` of the free item. fuel_free_item: a fuel sale above `min_fuel_kobo` gives
 * `free_quantity` of the free item.
 */
export const promotions = pgTable(
  'promotions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    /** buy_x_get_y: the item to buy. */
    productId: uuid('product_id'),
    /** buy_x_get_y: how many to buy, in thousandths of the base unit. */
    buyQuantityMilli: kobo('buy_quantity_milli'),
    freeProductId: uuid('free_product_id').notNull(),
    freeQuantityMilli: kobo('free_quantity_milli').notNull(),
    /** fuel_free_item: a fuel sale above this earns it. */
    minFuelKobo: kobo('min_fuel_kobo'),
    startsAt: at('starts_at').notNull(),
    endsAt: at('ends_at').notNull(),
    createdBy: uuid('created_by').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
    /** Stopped before its end. */
    cancelledAt: at('cancelled_at'),
  },
  (table) => [
    foreignKey({
      name: 'promotions_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'promotions_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
    foreignKey({
      name: 'promotions_free_product_fk',
      columns: [table.tenantId, table.freeProductId],
      foreignColumns: [products.tenantId, products.id],
    }),
  ],
);

/**
 * POS-07: a receipt to email, asked for at the till. The worker sends it once the sale has reached the
 * server. The address is used for this receipt only.
 */
export const receiptEmails = pgTable(
  'receipt_emails',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    saleId: uuid('sale_id').notNull(),
    email: text('email').notNull(),
    /** pending, sent or failed. */
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    sentAt: at('sent_at'),
    requestedAt: at('requested_at').notNull(),
    createdBy: uuid('created_by').notNull(),
    deviceId: uuid('device_id'),
    receivedAt: at('received_at').notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'receipt_emails_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    index('receipt_emails_status_idx').on(table.tenantId, table.status),
  ],
);
