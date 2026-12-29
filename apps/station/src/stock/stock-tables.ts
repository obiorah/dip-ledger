import { column, Table } from '@powersync/react-native';

// INV-02 to INV-04 (P1.6): the mart_stock stream in infra/powersync/sync-config.yaml. Quantities and costs are
// read back as text, so they never pass through a floating-point number (BR-NUM-01). Spread into
// sync/powersync.ts; the table this app writes is in stock-writable.ts, with its upload handler in apps/api.
// Supplier balances, bank details, average costs and the stock ledger never reach the phone.

/** INV-11: the business's suppliers, by name only. */
const mart_suppliers = new Table({
  tenant_id: column.text,
  name: column.text,
  archived_at: column.text,
});

/** INV-02: the station's orders that are sent and not yet all received. */
const purchase_orders = new Table({
  tenant_id: column.text,
  station_id: column.text,
  supplier_id: column.text,
  order_no: column.integer,
  status: column.text,
  expected_on: column.text,
  note: column.text,
  sent_at: column.text,
});

const purchase_order_lines = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    order_id: column.text,
    line_no: column.integer,
    product_id: column.text,
    unit_id: column.text,
    unit_name: column.text,
    factor_milli: column.text,
    quantity_milli: column.text,
    unit_cost_kobo: column.text,
  },
  { indexes: { order: ['order_id'] } },
);

/**
 * INV-03: goods received against the open orders, the server's and this device's own until they sync. The
 * lines go up with the row as JSON; the server's lines come down in goods_receipt_lines.
 */
const goods_receipts = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    supplier_id: column.text,
    order_id: column.text,
    supplier_invoice_no: column.text,
    status: column.text,
    received_at: column.text,
    received_by: column.text,
    // Sent with the row only.
    note: column.text,
    lines: column.text,
  },
  { trackMetadata: true },
);

const goods_receipt_lines = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    receipt_id: column.text,
    line_no: column.integer,
    order_line_id: column.text,
    product_id: column.text,
    unit_name: column.text,
    factor_milli: column.text,
    quantity_milli: column.text,
    base_quantity_milli: column.text,
    unit_cost_kobo: column.text,
    batch_no: column.text,
    expires_on: column.text,
  },
  { indexes: { receipt: ['receipt_id'] } },
);

export const STOCK_TABLES = {
  mart_suppliers,
  purchase_orders,
  purchase_order_lines,
  goods_receipts,
  goods_receipt_lines,
};
