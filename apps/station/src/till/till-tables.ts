import { column, Table } from '@powersync/react-native';

// POS-08, POS-10: the till's two tables that never leave the device. Apart from till-store.ts, so the
// till's screens and tests load without PowerSync.

/** POS-10: sales parked on this device. Local only: they are not sales until they are paid. */
export const parked_sales = new Table(
  {
    till_session_id: column.text,
    cashier_id: column.text,
    parked_at: column.text,
    cart: column.text,
  },
  { localOnly: true },
);

/**
 * POS-08: this device's code and the last receipt sequence it used, and BR-MRT-06's VAT rates, from the
 * sync token. One row; local only.
 */
export const till_device = new Table(
  { code: column.integer, last_seq: column.integer, vat_rates: column.text },
  { localOnly: true },
);

/**
 * POS-07: the receipt printer paired with this phone: its Bluetooth address, the paper width (58 or 80)
 * and the tenant's logo made ready for it (the printer's raster bytes, base64). One row; local only.
 */
export const till_printer = new Table(
  { address: column.text, name: column.text, paper: column.integer, logo: column.text },
  { localOnly: true },
);

/**
 * PRD-GAPS No. 112 (ADR 0038): the station's counted shop tills with their card sales and terminal totals, by the last
 * sync token. Local only.
 */
export const shop_tills = new Table(
  { trading_day: column.text, card_kobo: column.text, terminals: column.text },
  { localOnly: true },
);

export const TILL_LOCAL_TABLES = { parked_sales, till_device, till_printer, shop_tills };
