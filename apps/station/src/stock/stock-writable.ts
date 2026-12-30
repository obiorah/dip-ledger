// INV-03, INV-06, INV-07: what the shop stock screens write on the device (spread into sync/writable.ts). The server takes
// the contracts' columns (@dip-ledger/contracts mart-stock.ts); the rest only show the record until it
// syncs, and the server sets its own.

export const STOCK_WRITABLE: Readonly<Record<string, readonly string[]>> = {
  goods_receipts: [
    'supplier_id',
    'order_id',
    'supplier_invoice_no',
    'note',
    'lines',
    'status',
    'received_at',
  ],
  // INV-06: one figure counted, offline.
  stock_count_entries: [
    'count_id',
    'product_id',
    'round',
    'counted_milli',
    'counted_at',
    'unit_cost_kobo',
    'counted_by',
  ],
  // INV-07: stock written off with a reason, offline; the server dates it when it was made here.
  stock_write_offs: [
    'product_id',
    'quantity_milli',
    'reason',
    'note',
    'requested_at',
    'requested_by',
  ],
};

export const STOCK_SHOWN_UNTIL_SYNCED: Readonly<Record<string, readonly string[]>> = {
  // INV-04: the phone's preview of whether it waits for approval; the server checks it again.
  goods_receipts: ['status', 'received_at'],
  // INV-06: so the phone shows each counter their own figures only; the server takes the signed-in person.
  stock_count_entries: ['counted_by'],
  // INV-07: so the phone lists it until it syncs; the server takes the signed-in person and the upload's time.
  stock_write_offs: ['requested_at', 'requested_by'],
};
