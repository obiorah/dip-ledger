// POS-01 to POS-05, POS-09: what the till writes on the device (spread into sync/writable.ts). The server takes
// the contracts' columns (@dip-ledger/contracts mart.ts); the rest only show the record until it syncs.

export const TILL_WRITABLE: Readonly<Record<string, readonly string[]>> = {
  till_sessions: [
    'cashier_id',
    'opening_float_kobo',
    'station_id',
    'cashier_name',
    'status',
    'opened_at',
    'device_id',
  ],
  mart_sales: [
    'till_session_id',
    'receipt_no',
    'receipt_seq',
    'sale_discount_kobo',
    'total_kobo',
    'approved_by',
    'lines',
    'payments',
    'station_id',
    'gross_kobo',
    'discount_kobo',
    'vat_kobo',
    'sold_at',
    'created_by',
    'device_id',
  ],
  barcode_links: ['product_id', 'code'],
  // POS-09.
  mart_sale_voids: [
    'till_session_id',
    'sale_id',
    'reason',
    'note',
    'approved_by',
    'station_id',
    'created_by',
    'voided_at',
  ],
  mart_returns: [
    'till_session_id',
    'sale_id',
    'reason',
    'note',
    'refund_method',
    'refund_kobo',
    'approved_by',
    'lines',
    'station_id',
    'vat_kobo',
    'created_by',
    'returned_at',
  ],
};

export const TILL_SHOWN_UNTIL_SYNCED: Readonly<Record<string, readonly string[]>> = {
  till_sessions: ['station_id', 'cashier_name', 'status', 'opened_at', 'device_id'],
  mart_sales: [
    'station_id',
    'gross_kobo',
    'discount_kobo',
    'vat_kobo',
    'sold_at',
    'created_by',
    'device_id',
  ],
  mart_sale_voids: ['station_id', 'created_by', 'voided_at'],
  mart_returns: ['station_id', 'vat_kobo', 'created_by', 'returned_at'],
};
