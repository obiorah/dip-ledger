// The tables the station app may write, and their columns. The on-device outbox (powersync.ts) and the
// in-memory one the tests use (local-sync.ts) both refuse anything else, so a screen that writes a
// column the server sets (such as a pump test's witness, SHF-08) fails in tests, not on the phone.
import { TILL_SHOWN_UNTIL_SYNCED, TILL_WRITABLE } from '../till/till-writable';
import { WET_STOCK_SHOWN_UNTIL_SYNCED, WET_STOCK_WRITABLE } from '../wet-stock/wet-stock-writable';
import { STOCK_SHOWN_UNTIL_SYNCED, STOCK_WRITABLE } from '../stock/stock-writable';
import { EXPENSE_SHOWN_UNTIL_SYNCED, EXPENSE_WRITABLE } from '../expenses/expense-writable';

/** SHF-10: the columns of a count of the cash, written with a closing or a declaration. */
export const COUNT_COLUMN_NAMES = [
  'shift_id',
  'cash_count',
  'card_kobo',
  'transfer_kobo',
  'expected_sales_kobo',
  'expected_cash_kobo',
  'declared_cash_kobo',
  'variance_kobo',
  'band',
  'declared_at',
  'created_by',
  // EXP1-03: the approved expenses this device took off; the server works out its own.
  'petty_cash_kobo',
] as const;

/** Tables the app may write, and their columns (checked by insertStatement). */
export const WRITABLE: Readonly<Record<string, readonly string[]>> = {
  pump_service_events: ['pump_id', 'out_of_service', 'reason'],
  shifts: ['attendant_id', 'mode', 'status', 'opened_at', 'nozzles'],
  fuel_sales: [
    'shift_id',
    'nozzle_id',
    'product_id',
    'entered_as',
    'quantity_milli',
    'unit_price_kobo',
    'amount_kobo',
    'method',
    'reference',
    'sold_at',
  ],
  fuel_sale_voids: ['sale_id', 'reason', 'note', 'approved_by', 'voided_at'],
  shift_price_readings: ['shift_id', 'nozzle_id', 'effective_at', 'meter', 'read_at'],
  pump_tests: [
    'shift_id',
    'nozzle_id',
    'dispensed_milli',
    'returned_milli',
    'witness_staff_number',
    'reverses_id',
    'reason',
    'tested_at',
  ],
  shift_closings: [...COUNT_COLUMN_NAMES, 'nozzles'],
  shift_declarations: COUNT_COLUMN_NAMES,
  shift_decisions: ['shift_id', 'declaration_id', 'decision', 'comment'],
  terminal_totals: [
    'shift_id',
    'trading_day',
    'label',
    'total_kobo',
    'reason',
    'entered_at',
    'entered_by_name',
  ],
  notification_reads: ['notification_id'],
  ...TILL_WRITABLE,
  ...WET_STOCK_WRITABLE,
  ...STOCK_WRITABLE,
  ...EXPENSE_WRITABLE,
};

/**
 * SHF-08 and the rest: columns the device writes only to show its own record until the server's row syncs
 * down. The server never takes them from an upload (its contracts leave them out) and sets its own: the
 * status, the times, the variance and band it works out, who made it. Every other column a table here
 * sends must be one the server's contract takes (writable.test.ts), so a field only the server may set
 * can't be written by mistake again.
 */
export const SHOWN_UNTIL_SYNCED: Readonly<Record<string, readonly string[]>> = {
  shifts: ['status', 'opened_at'],
  fuel_sales: ['product_id', 'sold_at'],
  fuel_sale_voids: ['voided_at'],
  shift_price_readings: ['read_at'],
  pump_tests: ['tested_at'],
  shift_closings: [
    'expected_sales_kobo',
    'variance_kobo',
    'band',
    'declared_at',
    'created_by',
    'petty_cash_kobo',
  ],
  shift_declarations: [
    'expected_sales_kobo',
    'variance_kobo',
    'band',
    'declared_at',
    'created_by',
    'petty_cash_kobo',
  ],
  shift_decisions: ['shift_id'],
  terminal_totals: ['entered_at', 'entered_by_name'],
  ...TILL_SHOWN_UNTIL_SYNCED,
  ...WET_STOCK_SHOWN_UNTIL_SYNCED,
  ...STOCK_SHOWN_UNTIL_SYNCED,
  ...EXPENSE_SHOWN_UNTIL_SYNCED,
};

/** Throws as the on-device outbox does when a write names a table or column it may not write. */
export function checkWritable(table: string, values: Readonly<Record<string, unknown>>): void {
  const columns = WRITABLE[table];
  if (!columns) throw new Error(`${table} is not a local table`);
  for (const name of Object.keys(values)) {
    if (!columns.includes(name)) throw new Error(`${table} has no column ${name}`);
  }
}
