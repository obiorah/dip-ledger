/**
 * NFR-08 (ADR 0029): every table with a business's rows is named here once: in the export, with what it holds, or left
 * out, with why. A test compares the two lists with the database, so a new table cannot be forgotten.
 */
export const EXPORTED_TABLES: Record<string, string> = {
  tenants: 'The business and its settings',
  stations: 'Stations',
  memberships: 'People of the business, with name and email address',
  role_assignments: 'Who has which role, where and since when',
  invitations: 'Invitations to staff',
  station_attendants: 'Attendants of each station',
  devices: 'Registered phones',
  legal_acceptances: 'Who accepted our terms, and which version',
  support_grants: 'When Dip Ledger support was let in',
  audit_log: 'The audit log',
  documents: 'The list of photos; the files are in the folder "files"',
  station_licences: 'Licences sent for verification',
  // Forecourt
  products: 'Products: fuels and shop items',
  product_categories: 'Categories of shop items',
  product_custom_fields: 'Your own fields of shop items',
  product_units: 'Units a product is sold or bought in',
  product_variants: 'Variants of shop items',
  product_reorder_levels: 'Reorder levels',
  barcodes: 'Barcodes',
  prices: 'Prices, with the time each counts from',
  tanks: 'Tanks',
  tank_calibration_rows: 'Calibration charts of the tanks',
  pumps: 'Pumps',
  nozzles: 'Nozzles',
  meter_resets: 'Meters that were reset',
  pump_service_events: 'Pumps taken out of service and back',
  pump_tests: 'Pump tests',
  wetstock_tolerances: 'Tolerances for losses in the tanks',
  shifts: 'Shifts',
  shift_nozzles: 'Nozzles of each shift, with opening meters',
  shift_closings: 'Closings of shifts',
  shift_closing_segments: 'Closing meters and sales of each nozzle, split at a price change',
  shift_declarations: 'Cash, card and transfers declared for each shift',
  shift_decisions: 'Decisions on shifts',
  shift_reopenings: 'Shifts opened again',
  shift_price_readings: 'Meters read at a price change',
  terminal_totals: 'Totals of card terminals',
  fuel_sales: 'Fuel sales recorded one by one',
  fuel_sale_voids: 'Fuel sales that were voided',
  dips: 'Dips',
  deliveries: 'Deliveries of fuel',
  delivery_tanks: 'Tanks each delivery went into',
  delivery_meter_readings: 'Meters read before and after a delivery',
  delivery_costs: 'Costs of deliveries',
  delivery_claims: 'Claims for short deliveries',
  delivery_claim_events: 'What became of each claim',
  tank_transfers: 'Fuel moved between tanks',
  tank_transfer_arrivals: 'Fuel that arrived from another tank',
  tank_ledger: 'Every movement of fuel in the tanks',
  // Shop
  till_sessions: 'Till sessions of the shop',
  till_closings: 'Closings of tills',
  till_terminal_totals: 'Totals of the card terminals of each till',
  till_decisions: 'Decisions on tills',
  mart_sales: 'Shop sales',
  mart_sale_lines: 'Items of each shop sale',
  mart_sale_payments: 'How each shop sale was paid',
  mart_sale_voids: 'Shop sales that were voided',
  mart_returns: 'Returns to the shop',
  mart_return_lines: 'Items of each return',
  promotions: 'Promotions',
  quick_keys: 'Quick keys of the till',
  suppliers: 'Suppliers',
  purchase_orders: 'Purchase orders',
  purchase_order_lines: 'Items of each purchase order',
  goods_receipts: 'Goods received',
  goods_receipt_lines: 'Items of the goods received',
  supplier_invoices: 'Invoices of suppliers',
  supplier_invoice_receipts: 'Goods each supplier invoice is for',
  supplier_invoice_charges: 'Delivery charges and discounts on supplier invoices',
  supplier_invoice_voids: 'Supplier invoices that were voided',
  supplier_payments: 'Payments to suppliers',
  supplier_payment_allocations: 'Invoices each payment is for',
  supplier_payment_reversals: 'Payments to suppliers that were reversed',
  stock_ledger: 'Every movement of stock in the shop',
  stock_positions: 'Stock on hand and its average cost',
  stock_counts: 'Stock counts',
  stock_count_items: 'Items of each count, with the stock at its start',
  stock_count_entries: 'What was counted',
  stock_count_lines: 'Differences each count found',
  stock_adjustment_settings: 'Limits for stock corrections',
  stock_write_offs: 'Stock written off',
  stock_drum_openings: 'Drums of the store opened for sale by the litre',
  stock_transfers: 'Stock moved between stations',
  stock_transfer_lines: 'Items of each move',
  stock_transfer_arrivals: 'Moves that arrived',
  stock_transfer_arrival_lines: 'Items that arrived',
  stock_transfer_take_backs: 'Moves taken back',
  // Money
  expenses: 'Expenses',
  expense_categories: 'Categories of expenses',
  expense_decisions: 'Decisions on expenses',
  expense_cash_changes: 'Cash counts changed by a decision on an expense',
  expense_settings: 'Limits for expenses',
  bank_accounts: 'Bank accounts',
  lodgements: 'Money taken to the bank',
  lodgement_days: 'Days each lodgement is for',
  lodgement_reversals: 'Lodgements that were reversed',
  bank_statements: 'Bank statements read in',
  bank_statement_lines: 'Lines of the bank statements',
  bank_statement_reversals: 'Bank statements taken out again',
  bank_matches: 'Statement lines matched with records',
  bank_match_undos: 'Matches that were undone',
  // Needs attention
  sync_uploads: 'Records of phones that were held or refused',
  sync_attention_dealt: 'Held or refused records that were dealt with',
  pin_approvals: 'Approvals given on a phone with a PIN',
  pin_approval_denials: 'Approvals somebody says were not theirs',
  // The subscription
  subscriptions: 'Your subscription to Dip Ledger',
  subscription_addons: 'Your add-ons',
  billing_bills: 'Bills for your subscription',
  billing_payments: 'Payments of your subscription',
  billing_invoices: 'Invoices for your subscription',
};

export const LEFT_OUT_TABLES: Record<string, string> = {
  staff_pins: 'PINs, which nobody can read back',
  pin_lockouts: 'Wrong PINs counted for a moment',
  device_registrations: 'Codes that let a phone in',
  push_tokens: 'Keys that reach a phone or a browser',
  billing_authorizations: 'Keys to charge a card, kept encrypted',
  billing_mandates: 'Forms at Paystack to save a card',
  billing_events: 'Messages of Paystack, used once',
  billing_schedule: 'When the worker looks again',
  billing_notices: 'Emails about the subscription, as sent',
  billing_coupons: 'What a coupon left to take off; the bills show it',
  scheduled_plan_changes: 'How a new plan version is rolled out',
  addon_change_notices: 'How a changed add-on is rolled out',
  tenant_overrides: 'Written by Dip Ledger; the billing page shows them',
  device_entitlement_syncs: 'Which features each phone was told',
  first_steps: 'Measures how long it takes to get started',
  notifications: 'Messages about records that are in the export themselves',
  notification_deliveries: 'How each message was sent',
  notification_reads: 'Which messages were read',
  notification_preferences: "Each person's own choices",
  receipt_emails: 'How receipts were sent',
  purchase_order_emails: 'How purchase orders were sent',
  setup_dismissals: 'Steps of the set-up that were put away',
  stock_entry_positions: 'Worked out from the stock movements',
  report_exports: 'Files made from these records',
  business_exports: 'This export and earlier ones',
  sample_tenants: 'Marks businesses made of sample data',
  platform_admin_log: "Dip Ledger's own log; what support did is in the audit log",
};

/** A column with such a word in its name stays out, unless it is named below. */
const SECRET = /(^|_)(hash|secret|token|password|pin|credential|encrypted|auth|key|url)(_|$)/;
const NO_SECRET = new Set([
  'meter_resets.photo_key',
  'products.preset_key',
  'product_categories.starter_key',
  'expense_categories.preset_key',
]);
/** The id of the business is the same in every row; `metadata` belongs to the sign-in library. */
const ALWAYS_OUT = new Set(['tenant_id', 'metadata']);

export const isExported = (table: string, column: string) =>
  !ALWAYS_OUT.has(column) && (!SECRET.test(column) || NO_SECRET.has(`${table}.${column}`));

/** Which rows: what was applied is in the tables of the records themselves. */
export const ONLY_ROWS: Record<string, string> = { sync_uploads: `t.status <> 'applied'` };

/** The name that stands beside an id, and where it comes from. */
const NAMES: readonly [RegExp, string][] = [
  [/(^|_)station_id$/, 'stations'],
  [/(^|_)product_id$/, 'products'],
  [/(^|_)tank_id$/, 'tanks'],
  [/^nozzle_id$/, 'nozzles'],
  [/^pump_id$/, 'pumps'],
  [/^device_id$/, 'devices'],
  [/^supplier_id$/, 'suppliers'],
  [/^bank_account_id$/, 'bank_accounts'],
  [/(_by|^user_id|^attendant_id|^cashier_id|^approver_id|^inviter_id|^witness_id)$/, 'users'],
];

const words = (name: string) => {
  const text = name.replaceAll('_', ' ');
  return text[0]!.toUpperCase() + text.slice(1);
};

export interface ExportColumn {
  heading: string;
  /** SQL that gives text or null, over the row `t`. */
  select: string;
  /** Free text, which a spreadsheet must not run as a formula. */
  text: boolean;
}

/** One column of the database as columns of the file: readable units, Lagos time, and a name beside an id. */
export function exportColumns(table: string, name: string, type: string): ExportColumn[] {
  const t = `t."${name}"`;
  const scaled = (suffix: RegExp, unit: string, digits: number): ExportColumn => ({
    heading: `${words(name.replace(suffix, ''))} (${unit})`,
    select: `round(${t}::numeric / 1e${digits}, ${digits})::text`,
    text: false,
  });
  if (name.endsWith('_millikobo')) return [scaled(/_millikobo$/, 'naira', 5)];
  if (name.endsWith('_kobo')) return [scaled(/_kobo$/, 'naira', 2)];
  if (name.endsWith('_milli')) return [scaled(/_milli$/, 'litres or units', 3)];
  if (name.endsWith('_bp')) return [scaled(/_bp$/, 'percent', 2)];
  if (type === 'timestamp with time zone')
    return [
      {
        heading: `${words(name)} (Lagos time)`,
        select: `to_char(${t} AT TIME ZONE 'Africa/Lagos', 'YYYY-MM-DD HH24:MI:SS')`,
        text: false,
      },
    ];
  const plain = { heading: words(name), select: `${t}::text`, text: /text|json|ARRAY/.test(type) };
  const source = type === 'uuid' ? NAMES.find(([pattern]) => pattern.test(name))?.[1] : undefined;
  if (source)
    return [
      plain,
      {
        heading: words(name.replace(/_id$/, '').concat(' name')),
        select: `(SELECT n.name FROM ${source} n WHERE n.id = ${t})`,
        text: true,
      },
    ];
  if (table === 'role_assignments' && name === 'membership_id')
    return [
      plain,
      {
        heading: 'Person',
        select: `(SELECT n.name FROM memberships m JOIN users n ON n.id = m.user_id WHERE m.id = ${t})`,
        text: true,
      },
    ];
  return [plain];
}

/** The people's email addresses are with the accounts, not with the business. */
export const EXTRA_COLUMNS: Record<string, ExportColumn[]> = {
  memberships: [
    {
      heading: 'Email',
      select: '(SELECT n.email FROM users n WHERE n.id = t.user_id)',
      text: true,
    },
  ],
};
