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

/**
 * INV-05: the station's counts still open. What the ledger said when each started never reaches the phone:
 * counting is blind (INV-06).
 */
const stock_counts = new Table({
  tenant_id: column.text,
  station_id: column.text,
  kind: column.text,
  opening: column.integer,
  category_id: column.text,
  double_count: column.integer,
  note: column.text,
  status: column.text,
  started_at: column.text,
});

/** INV-05: the items an open count covers; the id is the count's and the item's together. */
const stock_count_items = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    count_id: column.text,
    product_id: column.text,
  },
  { indexes: { count: ['count_id'] } },
);

/**
 * INV-06: the figures this device's counter typed, theirs only, from the server and this device's own until
 * they sync. Another counter's figures never reach the phone.
 */
const stock_count_entries = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    count_id: column.text,
    product_id: column.text,
    round: column.integer,
    counted_milli: column.text,
    counted_at: column.text,
    counted_by: column.text,
    unit_cost_kobo: column.text,
  },
  { indexes: { count: ['count_id'] }, trackMetadata: true },
);

/**
 * INV-07 (P1.6 PR 5b): the station's write-offs waiting for approval, and this device's own until they sync. A
 * write-off that posts at once leaves the phone once it syncs; its value and the station's limit never reach it.
 */
const stock_write_offs = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    product_id: column.text,
    quantity_milli: column.text,
    reason: column.text,
    note: column.text,
    status: column.text,
    requested_at: column.text,
    requested_by: column.text,
  },
  { trackMetadata: true },
);

/** INV-10 (P1.6 PR 5c): the business's open stations, by name only, to send shop stock to. */
const mart_transfer_stations = new Table({
  tenant_id: column.text,
  name: column.text,
});

/**
 * INV-10: shop stock on the way from this station or to it, and this device's own sending until it syncs. The
 * lines go up with the row as JSON; the server's come down in stock_transfer_lines. No cost reaches the phone.
 */
const stock_transfers = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    to_station_id: column.text,
    status: column.text,
    note: column.text,
    sent_at: column.text,
    sent_by: column.text,
    // Sent with the row only.
    lines: column.text,
  },
  { trackMetadata: true },
);

const stock_transfer_lines = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    transfer_id: column.text,
    line_no: column.integer,
    product_id: column.text,
    quantity_milli: column.text,
  },
  { indexes: { transfer: ['transfer_id'] } },
);

/**
 * INV-10: an arrival recorded on this phone, until it syncs; none come down. Once it syncs its transfer is no
 * longer on the way and leaves the phone.
 */
const stock_transfer_arrivals = new Table(
  {
    transfer_id: column.text,
    note: column.text,
    lines: column.text,
    arrived_at: column.text,
  },
  { trackMetadata: true },
);

/** BR-MRT-03: a drum opened on this phone, until it is sent; none come down. */
const stock_drum_openings = new Table(
  {
    product_id: column.text,
    drums_milli: column.text,
    into_product_id: column.text,
    litres_each_milli: column.text,
    note: column.text,
    opened_at: column.text,
  },
  { trackMetadata: true },
);

/** BR-MRT-03: the drum items and what each turns into, by the last sync token. Its id is the drum item's; local only. */
const stock_drums = new Table(
  { into_product_id: column.text, litres_milli: column.text },
  { localOnly: true },
);

export const STOCK_TABLES = {
  mart_suppliers,
  purchase_orders,
  purchase_order_lines,
  goods_receipts,
  goods_receipt_lines,
  stock_counts,
  stock_count_items,
  stock_count_entries,
  stock_write_offs,
  mart_transfer_stations,
  stock_transfers,
  stock_transfer_lines,
  stock_transfer_arrivals,
  stock_drum_openings,
  stock_drums,
};
