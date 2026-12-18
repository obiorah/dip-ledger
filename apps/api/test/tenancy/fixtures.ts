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
};

/** Creates the rows a tenant's fixtures point at. Run as the superuser, after the tenant exists. */
export async function createRefs(admin: AdminClient, tenantId: string): Promise<TenantRefs> {
  const refs: TenantRefs = {
    userId: randomUUID(),
    membershipId: randomUUID(),
    spareUserId: randomUUID(),
    stationId: randomUUID(),
    deviceId: randomUUID(),
    subscriptionId: randomUUID(),
    addonVersionId: randomUUID(),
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
  await admin.query('INSERT INTO stations (id, tenant_id, name) VALUES ($1, $2, $3)', [
    refs.stationId,
    tenantId,
    'Ref station',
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
