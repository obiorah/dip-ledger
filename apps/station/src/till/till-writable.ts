// POS-01 to POS-05: what the till writes on the device (spread into sync/writable.ts). The server takes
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
};
