import { column, Table } from '@powersync/react-native';

// POS-01 to POS-14: the mart stream in infra/powersync/sync-config.yaml. Amounts and quantities are read
// back as text, so they never pass through a floating-point number (BR-NUM-01). The tables the till
// writes track who made a change and when; they are added to writable.ts with their upload handlers.

/** The business's till settings (one row, the tenant's id). */
const mart_settings = new Table({
  tenant_id: column.text,
  till_opening_float_kobo: column.text,
  till_variance_tier1_kobo: column.text,
  till_variance_tier2_kobo: column.text,
  cashier_discount_limit_bp: column.integer,
  cashier_return_limit_kobo: column.text,
});

/** POS-08: the station's code, the first part of a receipt number. */
const mart_stations = new Table({ tenant_id: column.text, code: column.text });

/** POS-12: items an attendant may sell from the forecourt. */
const mart_products = new Table({ tenant_id: column.text, forecourt: column.integer });

const quick_keys = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    page: column.integer,
    position: column.integer,
    product_id: column.text,
    unit_id: column.text,
  },
  { indexes: { place: ['page', 'position'] } },
);

const promotions = new Table({
  tenant_id: column.text,
  station_id: column.text,
  kind: column.text,
  name: column.text,
  product_id: column.text,
  buy_quantity_milli: column.text,
  free_product_id: column.text,
  free_quantity_milli: column.text,
  min_fuel_kobo: column.text,
  starts_at: column.text,
  ends_at: column.text,
});

const till_sessions = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    cashier_id: column.text,
    cashier_name: column.text,
    opening_float_kobo: column.text,
    status: column.text,
    opened_at: column.text,
    trading_day: column.text,
    device_id: column.text,
    shift_id: column.text,
  },
  { indexes: { cashier: ['cashier_id'] }, trackMetadata: true },
);

const mart_sales = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    till_session_id: column.text,
    receipt_no: column.text,
    receipt_seq: column.integer,
    customer_id: column.text,
    gross_kobo: column.text,
    discount_kobo: column.text,
    total_kobo: column.text,
    vat_kobo: column.text,
    sale_discount_kobo: column.text,
    approved_by: column.text,
    sold_at: column.text,
    trading_day: column.text,
    created_by: column.text,
    device_id: column.text,
    /** Written by the device only: the upload carries the lines and payments with the sale. */
    lines: column.text,
    payments: column.text,
  },
  { indexes: { till: ['till_session_id'], receipt: ['receipt_no'] }, trackMetadata: true },
);

const mart_sale_lines = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    till_session_id: column.text,
    sale_id: column.text,
    line_no: column.integer,
    product_id: column.text,
    unit_id: column.text,
    unit_name: column.text,
    factor_milli: column.text,
    quantity_milli: column.text,
    base_quantity_milli: column.text,
    unit_price_kobo: column.text,
    price_source: column.text,
    customer_id: column.text,
    gross_kobo: column.text,
    line_discount_kobo: column.text,
    sale_discount_kobo: column.text,
    net_kobo: column.text,
    vat_status: column.text,
    vat_rate_bp: column.integer,
    vat_kobo: column.text,
    promotion_id: column.text,
    fuel_sale_id: column.text,
  },
  { indexes: { sale: ['sale_id'] } },
);

const mart_sale_payments = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    till_session_id: column.text,
    sale_id: column.text,
    method: column.text,
    amount_kobo: column.text,
    tendered_kobo: column.text,
    change_kobo: column.text,
    reference: column.text,
  },
  { indexes: { sale: ['sale_id'] } },
);

const mart_sale_voids = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    till_session_id: column.text,
    sale_id: column.text,
    reason: column.text,
    note: column.text,
    created_by: column.text,
    approved_by: column.text,
    voided_at: column.text,
  },
  { indexes: { sale: ['sale_id'] }, trackMetadata: true },
);

const mart_returns = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    till_session_id: column.text,
    sale_id: column.text,
    reason: column.text,
    note: column.text,
    refund_method: column.text,
    refund_kobo: column.text,
    vat_kobo: column.text,
    created_by: column.text,
    approved_by: column.text,
    returned_at: column.text,
    trading_day: column.text,
    /** POS-09: the lines as uploaded; the device's own until the server's mart_return_lines come. */
    lines: column.text,
  },
  { indexes: { sale: ['sale_id'], till: ['till_session_id'] }, trackMetadata: true },
);

const mart_return_lines = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    till_session_id: column.text,
    return_id: column.text,
    sale_line_id: column.text,
    product_id: column.text,
    quantity_milli: column.text,
    base_quantity_milli: column.text,
    refund_kobo: column.text,
    vat_kobo: column.text,
    condition: column.text,
  },
  { indexes: { return: ['return_id'], sale_line: ['sale_line_id'] } },
);

const till_closings = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    till_session_id: column.text,
    attempt: column.integer,
    cash_sales_kobo: column.text,
    cash_refunds_kobo: column.text,
    petty_cash_kobo: column.text,
    opening_float_kobo: column.text,
    card_kobo: column.text,
    transfer_kobo: column.text,
    expected_cash_kobo: column.text,
    declared_cash_kobo: column.text,
    /** Written by the device only: the count by notes the upload carries, as JSON. */
    cash_count: column.text,
    /** Written by the device only: the card terminals' totals the upload carries, as JSON (ADR 0038). */
    terminals: column.text,
    variance_kobo: column.text,
    band: column.text,
    closed_at: column.text,
    created_by: column.text,
  },
  { indexes: { till: ['till_session_id'] }, trackMetadata: true },
);

const till_decisions = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    till_session_id: column.text,
    closing_id: column.text,
    decision: column.text,
    comment: column.text,
    decided_by_name: column.text,
    decided_at: column.text,
  },
  { indexes: { closing: ['closing_id'] }, trackMetadata: true },
);

/**
 * POS-04: barcodes linked at the till. Upload only: the server adds each to barcodes, which then
 * downloads; until then the till reads it from here.
 */
const barcode_links = new Table(
  { product_id: column.text, code: column.text },
  { indexes: { code: ['code'] }, trackMetadata: true },
);

/**
 * POS-07: a receipt the customer asked for by email. Upload only, so an address never goes to other
 * phones; the worker sends it once the sale is on the server.
 */
const receipt_emails = new Table(
  { sale_id: column.text, email: column.text },
  { trackMetadata: true },
);

/** Spread into the station's schema (powersync.ts). */
export const MART_TABLES = {
  mart_settings,
  mart_stations,
  mart_products,
  quick_keys,
  promotions,
  till_sessions,
  mart_sales,
  mart_sale_lines,
  mart_sale_payments,
  mart_sale_voids,
  mart_returns,
  mart_return_lines,
  till_closings,
  till_decisions,
  barcode_links,
  receipt_emails,
};
