// PLT-01 cross-tenant suite: one entry per tenant table. tables.test.ts fails if a table in the
// migrated schema has no entry here, so a new table can't ship without being tested for isolation.
//
// `values(tenantId, refs)` returns the columns for one valid row of that tenant. Rows are inserted by
// the superuser during setup, so they may reference the tenant's rows in `refs`, made by createRefs.
import { randomUUID } from 'node:crypto';
import type { AdminClient } from '@dip-ledger/db/testing';
import { createMartRefs, MART_FIXTURES, type MartRefs } from './mart-fixtures.js';
import { createWetStockRefs, WET_STOCK_FIXTURES, type WetStockRefs } from './wet-stock-fixtures.js';
import { DOCUMENT_FIXTURES } from './documents-fixtures.js';
import { BILLING_FIXTURES } from './billing-fixtures.js';
import { BANK_FIXTURES, createBankRefs, type BankRefs } from './banking-fixtures.js';
import { createExpenseRefs, EXPENSE_FIXTURES, type ExpenseRefs } from './expense-fixtures.js';

/** Rows each test tenant has before the battery runs, for fixtures to point at. */
export interface TenantRefs {
  /** A user with `membershipId`. */
  userId: string;
  membershipId: string;
  /** A user with no membership yet, for the memberships fixture row. */
  spareUserId: string;
  stationId: string;
  deviceId: string;
  /** The id the subscriptions fixture gives its row, for subscription_addons to point at. */
  subscriptionId: string;
  /** A platform add-on version (BIL-13) for subscription_addons. */
  addonVersionId: string;
  /** A platform coupon (BIL-09) for billing_coupons. */
  couponId: string;
  /** A move (ADM-10) from a plan version nobody is on, for scheduled_plan_changes. */
  rollout: { seq: string; versionId: string };
  /** Station setup at `stationId` (SET-01 to SET-07). */
  fuelProductId: string;
  itemId: string;
  tankId: string;
  pumpId: string;
  nozzleId: string;
  /** A member with no other fixture row. */
  attendantId: string;
  /** A shift whose nozzle has been released, with a sale (SHF-01, SHF-03). */
  shiftId: string;
  saleId: string;
  /** The closing of that shift, and its first declaration, which has the same id (SHF-09, SHF-10). */
  closingId: string;
  /** A shift with no nozzles yet, for the shift_nozzles fixture row. */
  emptyShiftId: string;
  /** Told to `userId`, with no delivery yet and not read (NOT-01). */
  notificationId: string;
  /** A refused upload from `deviceId`, for the sync_attention_dealt fixture row (DEV-09). */
  uploadId: string;
  /** A void that `userId` approved with their PIN, for the pin_approval_denials fixture row. */
  pinApprovalId: string;
  /** The mart till's rows (mart-fixtures.ts). */
  mart?: MartRefs;
  /** Wet stock and deliveries (wet-stock-fixtures.ts). */
  wetStock?: WetStockRefs;
  /** Expenses (expense-fixtures.ts). */
  expenses?: ExpenseRefs;
  /** Bank accounts and lodgements (banking-fixtures.ts). */
  bank?: BankRefs;
}

export interface TableFixture {
  /** The column RLS keys on: `id` for the tenant root, `tenant_id` everywhere else. */
  column: 'id' | 'tenant_id';
  /**
   * PLT-12: the app role may not UPDATE or DELETE any row, its own tenant's included. The battery
   * then expects those statements to be refused rather than to touch nothing.
   */
  appendOnly?: boolean;
  /** Rows may change but are never deleted (archived instead): the battery expects DELETE to be refused. */
  noDelete?: boolean;
  values(tenantId: string, refs: TenantRefs | undefined): Record<string, unknown>;
}

function need(refs: TenantRefs | undefined): TenantRefs {
  if (!refs) throw new Error('This fixture needs the tenant refs from createRefs');
  return refs;
}

export const TABLE_FIXTURES: Record<string, TableFixture> = {
  tenants: {
    column: 'id',
    values: (tenantId) => ({ id: tenantId, name: `Tenant ${tenantId.slice(0, 8)}` }),
  },
  stations: {
    column: 'tenant_id',
    values: (tenantId) => ({ tenant_id: tenantId, name: 'Battery station' }),
  },
  memberships: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({ tenant_id: tenantId, user_id: need(refs).spareUserId }),
  },
  role_assignments: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      membership_id: need(refs).membershipId,
      role: 'pump_attendant',
      station_id: need(refs).stationId,
    }),
  },
  invitations: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      name: 'Battery invitee',
      roles: JSON.stringify([{ role: 'pump_attendant', stationId: need(refs).stationId }]),
      code_hash: randomUUID(),
      expires_at: new Date(Date.now() + 86_400_000),
      inviter_id: need(refs).userId,
    }),
  },
  devices: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      station_id: need(refs).stationId,
      name: 'Battery device',
      secret_hash: 'x',
    }),
  },
  device_registrations: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      station_id: need(refs).stationId,
      name: 'Battery registration',
      code_hash: randomUUID(),
      created_by: need(refs).userId,
      expires_at: new Date(Date.now() + 900_000),
    }),
  },
  staff_pins: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      membership_id: need(refs).membershipId,
      pin_hash: 'x',
    }),
  },
  pin_lockouts: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      membership_id: need(refs).membershipId,
      device_id: need(refs).deviceId,
    }),
  },
  setup_dismissals: {
    column: 'tenant_id',
    values: (tenantId) => ({
      tenant_id: tenantId,
      step: 'catalogue',
      dismissed_by: '00000000-0000-4000-8000-00000000d15a',
    }),
  },
  audit_log: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId) => ({ tenant_id: tenantId, action: 'battery.test', entity_type: 'battery' }),
  },
  subscriptions: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      id: need(refs).subscriptionId,
      tenant_id: tenantId,
      // Growth v1, seeded by migration 0002.
      plan_version_id: '00000000-0000-4000-8000-000000000102',
      status: 'trialing',
    }),
  },
  // After subscriptions too.
  ...BILLING_FIXTURES,
  // After subscriptions: its row points at the one the subscriptions fixture made (BIL-11, BIL-13).
  subscription_addons: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      subscription_id: need(refs).subscriptionId,
      addon_version_id: need(refs).addonVersionId,
      status: 'active',
    }),
  },
  // DEV-02: the upload journal.
  sync_uploads: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      device_id: need(refs).deviceId,
      op_id: randomUUID(),
      op: 'PUT',
      table_name: 'probe',
      record_id: randomUUID(),
      payload: '{}',
      client_created_at: new Date().toISOString(),
      status: 'applied',
    }),
  },
  // DEV-09 (CTO, 28 Dec 2026): a refused upload marked dealt with.
  sync_attention_dealt: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      upload_id: need(refs).uploadId,
      dealt_by: need(refs).userId,
      note: 'Battery',
    }),
  },
  // SHF-06, POS-09 (CTO, 2 Jan 2027): what a manager approved with their PIN, and "This was not me".
  legal_acceptances: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      user_id: need(refs).userId,
      document: 'terms',
      version: 'battery',
      accepted_at: '2026-12-20T09:00:00Z',
    }),
  },
  pin_approvals: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => pinApprovalRow(tenantId, need(refs), randomUUID()),
  },
  pin_approval_denials: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      approval_id: need(refs).pinApprovalId,
      denied_by: need(refs).userId,
      note: 'Battery',
    }),
  },
  // BR-SUB-09: the entitlements each device was handed.
  device_entitlement_syncs: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      device_id: need(refs).deviceId,
      features: '{"mart.pos":true}',
    }),
  },
  // SET-01 to SET-14: station setup, the catalogue and prices. Names are random because each tenant's
  // are unique and the battery tries one row per tenant more than once.
  products: {
    column: 'tenant_id',
    values: (tenantId) => ({
      tenant_id: tenantId,
      kind: 'mart',
      name: `Item ${randomUUID()}`,
      unit: 'piece',
      vat_status: 'standard',
    }),
  },
  product_categories: {
    column: 'tenant_id',
    values: (tenantId) => ({ tenant_id: tenantId, name: `Category ${randomUUID()}` }),
  },
  product_custom_fields: {
    column: 'tenant_id',
    values: (tenantId) => ({ tenant_id: tenantId, name: `Field ${randomUUID()}` }),
  },
  product_units: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      product_id: need(refs).itemId,
      name: `Pack ${randomUUID()}`,
      factor_milli: 24_000,
    }),
  },
  product_variants: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      product_id: need(refs).itemId,
      size: randomUUID(),
    }),
  },
  barcodes: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      product_id: need(refs).itemId,
      code: randomUUID(),
    }),
  },
  product_reorder_levels: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      station_id: need(refs).stationId,
      product_id: need(refs).itemId,
      level_milli: 5_000,
    }),
  },
  tanks: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      station_id: need(refs).stationId,
      product_id: need(refs).fuelProductId,
      name: `Tank ${randomUUID()}`,
      capacity_milli: 33_000_000,
    }),
  },
  tank_calibration_rows: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      station_id: need(refs).stationId,
      tank_id: need(refs).tankId,
      dip_mm: 100,
      volume_milli: 900_000,
    }),
  },
  pumps: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      station_id: need(refs).stationId,
      name: `Pump ${randomUUID()}`,
    }),
  },
  pump_service_events: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      station_id: need(refs).stationId,
      pump_id: need(refs).pumpId,
      out_of_service: true,
      reason: 'Broken hose',
      created_by: need(refs).userId,
    }),
  },
  nozzles: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      station_id: need(refs).stationId,
      pump_id: need(refs).pumpId,
      tank_id: need(refs).tankId,
      name: `Nozzle ${randomUUID()}`,
      starting_meter: '100.00',
      meter_reading: '100.00',
    }),
  },
  meter_resets: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      station_id: need(refs).stationId,
      nozzle_id: need(refs).nozzleId,
      old_reading: '100.00',
      old_final: '120.50',
      new_start: '0',
      reason: 'New meter',
      created_by: need(refs).userId,
    }),
  },
  shifts: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => shiftRow(tenantId, need(refs), randomUUID()),
  },
  shift_nozzles: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => shiftNozzleRow(tenantId, need(refs), need(refs).emptyShiftId),
  },
  fuel_sales: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => saleRow(tenantId, need(refs), randomUUID()),
  },
  fuel_sale_voids: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: need(refs).stationId,
      shift_id: need(refs).shiftId,
      sale_id: need(refs).saleId,
      reason: 'wrong_amount',
      created_by: need(refs).userId,
      voided_at: '2026-12-19T09:01:00Z',
    }),
  },
  shift_price_readings: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: need(refs).stationId,
      shift_id: need(refs).shiftId,
      nozzle_id: need(refs).nozzleId,
      effective_at: '2026-12-19T10:00:00Z',
      meter: '105.00',
      read_at: '2026-12-19T10:05:00Z',
      created_by: need(refs).userId,
    }),
  },
  pump_tests: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: need(refs).stationId,
      shift_id: need(refs).shiftId,
      nozzle_id: need(refs).nozzleId,
      dispensed_milli: '20000',
      returned_milli: '20000',
      witness: 'Battery witness',
      tested_at: '2026-12-19T10:10:00Z',
      created_by: need(refs).userId,
    }),
  },
  shift_closings: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => closingRow(tenantId, need(refs), randomUUID(), 2),
  },
  shift_closing_segments: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      station_id: need(refs).stationId,
      shift_id: need(refs).shiftId,
      closing_id: need(refs).closingId,
      nozzle_id: need(refs).nozzleId,
      segment: 0,
      starts_at: '2026-12-19T06:00:00Z',
      price_kobo: '95000',
      end_meter: '110.00',
      returned_milli: '0',
      sold_milli: '10000',
      value_kobo: '950000',
    }),
  },
  shift_declarations: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => declarationRow(tenantId, need(refs), randomUUID(), 2),
  },
  shift_decisions: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: need(refs).stationId,
      shift_id: need(refs).shiftId,
      declaration_id: need(refs).closingId,
      decision: 'approve',
      comment: 'Battery',
      decided_by: need(refs).userId,
      decided_at: '2026-12-19T17:05:00Z',
    }),
  },
  shift_reopenings: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: need(refs).stationId,
      shift_id: need(refs).shiftId,
      closing_id: need(refs).closingId,
      reason: 'Battery',
      reopened_by: need(refs).userId,
    }),
  },
  terminal_totals: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: need(refs).stationId,
      trading_day: '2026-12-19',
      shift_id: need(refs).shiftId,
      label: 'POS 1',
      total_kobo: '100000',
      entered_at: '2026-12-19T17:10:00Z',
      created_by: need(refs).userId,
    }),
  },
  station_attendants: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      station_id: need(refs).stationId,
      user_id: need(refs).attendantId,
      name: 'Battery attendant',
    }),
  },
  notifications: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => notificationRow(tenantId, need(refs), randomUUID()),
  },
  notification_deliveries: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      user_id: need(refs).userId,
      notification_id: need(refs).notificationId,
      channel: 'email',
    }),
  },
  notification_reads: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      user_id: need(refs).userId,
      notification_id: need(refs).notificationId,
      read_at: '2026-12-19T09:00:00Z',
    }),
  },
  notification_preferences: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      user_id: need(refs).userId,
      type: 'long_shift',
      channel: 'email',
      enabled: true,
    }),
  },
  push_tokens: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      user_id: need(refs).userId,
      kind: 'expo',
      token: `ExponentPushToken[${randomUUID()}]`,
      device_id: need(refs).deviceId,
      session_id: randomUUID(),
    }),
  },
  // Only ends_at and ended_by can be updated, so moving a price to another tenant is refused.
  prices: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      product_id: need(refs).fuelProductId,
      station_id: need(refs).stationId,
      price_kobo: 100_000,
      effective_at: new Date(),
      set_by: need(refs).userId,
    }),
  },
  ...MART_FIXTURES,
  business_exports: {
    column: 'tenant_id',
    appendOnly: true,
    // Not pending, of which there is one at a time.
    values: (tenantId) => ({
      tenant_id: tenantId,
      requested_by: randomUUID(),
      status: 'failed',
    }),
  },
  report_exports: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId) => ({
      tenant_id: tenantId,
      requested_by: randomUUID(),
      report_key: 'payment-mix',
      from_day: '2027-01-01',
      to_day: '2027-01-01',
      format: 'xlsx',
    }),
  },
  ...WET_STOCK_FIXTURES,
  ...DOCUMENT_FIXTURES,
  ...EXPENSE_FIXTURES,
  ...BANK_FIXTURES,
};

const shiftRow = (tenantId: string, refs: TenantRefs, id: string) => ({
  id,
  tenant_id: tenantId,
  station_id: refs.stationId,
  attendant_id: refs.userId,
  mode: 'per_transaction',
  opened_at: '2026-12-19T06:00:00Z',
  trading_day: '2026-12-19',
  created_by: refs.userId,
});
const shiftNozzleRow = (tenantId: string, refs: TenantRefs, shiftId: string) => ({
  tenant_id: tenantId,
  station_id: refs.stationId,
  shift_id: shiftId,
  nozzle_id: refs.nozzleId,
  tank_id: refs.tankId,
  product_id: refs.fuelProductId,
  opening_meter: '100.00',
  previous_meter: '100.00',
});
const saleRow = (tenantId: string, refs: TenantRefs, id: string) => ({
  id,
  tenant_id: tenantId,
  station_id: refs.stationId,
  shift_id: refs.shiftId,
  nozzle_id: refs.nozzleId,
  product_id: refs.fuelProductId,
  entered_as: 'litres',
  quantity_milli: '10000',
  unit_price_kobo: '95000',
  amount_kobo: '950000',
  method: 'cash',
  sold_at: '2026-12-19T09:00:00Z',
  trading_day: '2026-12-19',
  created_by: refs.userId,
});

const notificationRow = (tenantId: string, refs: TenantRefs, id: string) => ({
  id,
  tenant_id: tenantId,
  user_id: refs.userId,
  type: 'long_shift',
  station_id: refs.stationId,
  entity_type: 'shift',
  entity_id: refs.shiftId,
  params: '{}',
  in_app: true,
  dedupe_key: `battery:${id}`,
});

const closingRow = (tenantId: string, refs: TenantRefs, id: string, version: number) => ({
  id,
  tenant_id: tenantId,
  station_id: refs.stationId,
  shift_id: refs.shiftId,
  version,
  closed_at: '2026-12-19T17:00:00Z',
  expected_sales_kobo: '950000',
  created_by: refs.userId,
});
const declarationRow = (tenantId: string, refs: TenantRefs, id: string, attempt: number) => ({
  id,
  tenant_id: tenantId,
  station_id: refs.stationId,
  shift_id: refs.shiftId,
  closing_id: refs.closingId,
  attempt,
  card_kobo: '0',
  transfer_kobo: '0',
  expected_sales_kobo: '950000',
  expected_cash_kobo: '950000',
  declared_cash_kobo: '450000',
  variance_kobo: '-500000',
  band: 'manager',
  declared_at: '2026-12-19T17:00:00Z',
  created_by: refs.userId,
});

/** Creates the rows a tenant's fixtures point at. Run as the superuser, after the tenant exists. */
export async function createRefs(admin: AdminClient, tenantId: string): Promise<TenantRefs> {
  const stationId = randomUUID();
  await admin.query('INSERT INTO stations (id, tenant_id, name) VALUES ($1, $2, $3)', [
    stationId,
    tenantId,
    'Ref station',
  ]);
  const refs: TenantRefs = {
    userId: randomUUID(),
    membershipId: randomUUID(),
    spareUserId: randomUUID(),
    stationId,
    deviceId: randomUUID(),
    subscriptionId: randomUUID(),
    addonVersionId: randomUUID(),
    couponId: randomUUID(),
    rollout: await createRollout(admin),
    attendantId: randomUUID(),
    shiftId: randomUUID(),
    saleId: randomUUID(),
    emptyShiftId: randomUUID(),
    closingId: randomUUID(),
    notificationId: randomUUID(),
    uploadId: randomUUID(),
    pinApprovalId: randomUUID(),
    ...(await createForecourt(admin, tenantId, stationId)),
  };
  for (const userId of [refs.userId, refs.spareUserId, refs.attendantId]) {
    await admin.query('INSERT INTO users (id, name, email) VALUES ($1, $2, $3)', [
      userId,
      'Battery user',
      `${userId}@example.com`,
    ]);
  }
  await admin.query('INSERT INTO memberships (id, tenant_id, user_id) VALUES ($1, $2, $3)', [
    refs.membershipId,
    tenantId,
    refs.userId,
  ]);
  await admin.query(
    'INSERT INTO devices (id, tenant_id, station_id, name, secret_hash) VALUES ($1, $2, $3, $4, $5)',
    [refs.deviceId, tenantId, refs.stationId, 'Ref device', 'x'],
  );
  await admin.query(
    `INSERT INTO sync_uploads (id, tenant_id, device_id, op_id, op, table_name, record_id, payload,
       client_created_at, status)
     VALUES ($1, $2, $3, $4, 'PUT', 'probe', $5, '{}', now(), 'rejected')`,
    [refs.uploadId, tenantId, refs.deviceId, randomUUID(), randomUUID()],
  );
  await admin.query('INSERT INTO memberships (tenant_id, user_id) VALUES ($1, $2)', [
    tenantId,
    refs.attendantId,
  ]);
  const insert = (table: string, row: Record<string, unknown>) =>
    admin.query(
      `INSERT INTO ${table} (${Object.keys(row).join(', ')})
       VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`)})`,
      Object.values(row),
    );
  await insert('pin_approvals', pinApprovalRow(tenantId, refs, refs.pinApprovalId));
  await insert('shifts', shiftRow(tenantId, refs, refs.shiftId));
  await insert('shifts', shiftRow(tenantId, refs, refs.emptyShiftId));
  await insert('shift_nozzles', {
    ...shiftNozzleRow(tenantId, refs, refs.shiftId),
    released_at: '2026-12-19T17:00:00Z',
  });
  await insert('fuel_sales', saleRow(tenantId, refs, refs.saleId));
  await insert('shift_closings', closingRow(tenantId, refs, refs.closingId, 1));
  await insert('shift_declarations', declarationRow(tenantId, refs, refs.closingId, 1));
  await insert('notifications', notificationRow(tenantId, refs, refs.notificationId));
  const addonId = randomUUID();
  await admin.query(
    `INSERT INTO addons (id, key, name, display_order, status) VALUES ($1, $2, 'Battery add-on', 99, 'active')`,
    [addonId, `battery-${addonId}`],
  );
  await admin.query(
    'INSERT INTO addon_versions (id, addon_id, version, price_per_station_kobo) VALUES ($1, $2, 1, 0)',
    [refs.addonVersionId, addonId],
  );
  await admin.query(
    "INSERT INTO coupons (id, code, kind, percent_bp, months) VALUES ($1, $2, 'percent', 5000, 6)",
    [refs.couponId, `BATTERY-${refs.couponId.slice(0, 8).toUpperCase()}`],
  );
  refs.mart = await createMartRefs(admin, tenantId, refs);
  refs.wetStock = await createWetStockRefs(admin, tenantId, refs);
  refs.expenses = await createExpenseRefs(admin, tenantId, refs);
  refs.bank = await createBankRefs(admin, tenantId, refs);
  return refs;
}

/** From a version of Starter far below the real one, which no business is on, so that no other test is concerned. */
async function createRollout(admin: AdminClient): Promise<TenantRefs['rollout']> {
  const versionId = randomUUID();
  await admin.query(
    `INSERT INTO plan_versions (id, plan_id, version, price_per_station_kobo)
     VALUES ($1, '00000000-0000-4000-8000-000000000001', $2, 0)`,
    [versionId, -1000 - Math.floor(Math.random() * 1_000_000_000)],
  );
  const { rows } = await admin.query<{ seq: string }>(
    `INSERT INTO plan_rollouts (mode, from_version_id, to_version_id, reason, created_by)
     VALUES ('move', $1, $1, 'Battery', $2) RETURNING seq`,
    [versionId, randomUUID()],
  );
  return { seq: rows[0]!.seq, versionId };
}

/** A tank with a pump and nozzle at the station, and a mart item. Also used by the route suite. */
export async function createForecourt(admin: AdminClient, tenantId: string, stationId: string) {
  const ids = {
    itemId: randomUUID(),
    tankId: randomUUID(),
    pumpId: randomUUID(),
    nozzleId: randomUUID(),
  };
  // Every tenant starts with the fuel products (SET-02).
  const fuel = await admin.query<{ id: string }>(
    `SELECT id FROM products WHERE tenant_id = $1 AND preset_key = 'PMS'`,
    [tenantId],
  );
  const fuelProductId = fuel.rows[0]!.id;
  await admin.query(
    `INSERT INTO products (id, tenant_id, kind, name, unit, vat_status)
     VALUES ($1, $2, 'mart', $3, 'piece', 'standard')`,
    [ids.itemId, tenantId, `Ref item ${ids.itemId}`],
  );
  await admin.query(
    `INSERT INTO tanks (id, tenant_id, station_id, product_id, name, capacity_milli)
     VALUES ($1, $2, $3, $4, $5, 33000000)`,
    [ids.tankId, tenantId, stationId, fuelProductId, `Ref tank ${ids.tankId}`],
  );
  await admin.query('INSERT INTO pumps (id, tenant_id, station_id, name) VALUES ($1, $2, $3, $4)', [
    ids.pumpId,
    tenantId,
    stationId,
    `Ref pump ${ids.pumpId}`,
  ]);
  await admin.query(
    `INSERT INTO nozzles (id, tenant_id, station_id, pump_id, tank_id, name, starting_meter, meter_reading)
     VALUES ($1, $2, $3, $4, $5, $6, 100, 100)`,
    [ids.nozzleId, tenantId, stationId, ids.pumpId, ids.tankId, `Ref nozzle ${ids.nozzleId}`],
  );
  return { fuelProductId, ...ids };
}

function pinApprovalRow(tenantId: string, refs: TenantRefs, id: string) {
  return {
    id,
    tenant_id: tenantId,
    station_id: refs.stationId,
    device_id: refs.deviceId,
    kind: 'fuel_void',
    table_name: 'fuel_sale_voids',
    record_id: randomUUID(),
    amount_kobo: '100',
    about: 'Battery',
    approver_id: refs.userId,
    asked_by: refs.attendantId,
    approved_at: '2026-12-19T12:00:00Z',
  };
}
