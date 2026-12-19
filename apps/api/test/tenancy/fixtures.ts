// PLT-01 cross-tenant suite: one entry per tenant table. tables.test.ts fails if a table in the
// migrated schema has no entry here, so a new table can't ship without being tested for isolation.
//
// `values(tenantId, refs)` returns the columns for one valid row of that tenant. Rows are inserted by
// the superuser during setup, so they may reference the tenant's rows in `refs`, made by createRefs.
import { randomUUID } from 'node:crypto';
import type { AdminClient } from '@dip-ledger/db/testing';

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
  /** Station setup at `stationId` (SET-01 to SET-07). */
  fuelProductId: string;
  itemId: string;
  tankId: string;
  pumpId: string;
  nozzleId: string;
}

export interface TableFixture {
  /** The column RLS keys on: `id` for the tenant root, `tenant_id` everywhere else. */
  column: 'id' | 'tenant_id';
  /**
   * PLT-12: the app role may not UPDATE or DELETE any row, its own tenant's included. The battery
   * then expects those statements to be refused rather than to touch nothing.
   */
  appendOnly?: boolean;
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
};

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
    ...(await createForecourt(admin, tenantId, stationId)),
  };
  for (const userId of [refs.userId, refs.spareUserId]) {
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
  const addonId = randomUUID();
  await admin.query(
    `INSERT INTO addons (id, key, name, display_order, status) VALUES ($1, $2, 'Battery add-on', 99, 'active')`,
    [addonId, `battery-${addonId}`],
  );
  await admin.query(
    'INSERT INTO addon_versions (id, addon_id, version, price_per_station_kobo) VALUES ($1, $2, 1, 0)',
    [refs.addonVersionId, addonId],
  );
  return refs;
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
