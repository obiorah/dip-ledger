import { sql } from 'drizzle-orm';
import {
  date,
  bigint,
  foreignKey,
  integer,
  jsonb,
  numeric,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
  boolean,
} from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { tenants } from './tenants.js';

// People, roles and devices inside a tenant (PLT-04 to PLT-10, ROLE-01 to ROLE-05).
// Every reference to another tenant table includes tenant_id, so a row can't point into another
// tenant (rls-check rule 4).

const tenantId = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id);

/** SET-01. `archived_at` is its status: active, or archived and hidden from selection (SET-14). */
export const stations = pgTable(
  'stations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    name: text('name').notNull(),
    /** Short and unique in the tenant, e.g. IKJ. The default only keeps it unique until one is chosen. */
    code: text('code')
      .notNull()
      .default(sql`'S' || upper(substr(md5(random()::text), 1, 7))`),
    address: text('address'),
    state: text('state'),
    lga: text('lga'),
    /** GPS in degrees. A position, not a quantity: nothing is calculated from it. */
    latitude: numeric('latitude', { precision: 9, scale: 6 }),
    longitude: numeric('longitude', { precision: 9, scale: 6 }),
    nmdpraLicenceNo: text('nmdpra_licence_no'),
    /** BR-SHF-11: how attendants record sales here, 'per_transaction' or 'totals'. */
    recordingMode: text('recording_mode').notNull().default('per_transaction'),
    /** RPT-09: the running total of lodgements starts here when it is later than the first lodgement; null = there. */
    lodgementsStart: date('lodgements_start'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('stations_tenant_id_id_key').on(table.tenantId, table.id),
    unique('stations_tenant_id_code_key').on(table.tenantId, table.code),
  ],
);

/**
 * A user's membership of a tenant (PLT-08). Better Auth's `member` model. Authority comes from
 * role_assignments, not from `role`, which the plugin requires and is always 'member'.
 */
export const memberships = pgTable(
  'memberships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    role: text('role').notNull().default('member'),
    /** What staff type on a shared device with their PIN (PLT-05). Unique in the tenant. */
    staffNumber: text('staff_number'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** PLT-10: set when deactivated; the row and its history stay. */
    deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
    deactivatedBy: uuid('deactivated_by'),
  },
  (table) => [
    unique('memberships_tenant_id_id_key').on(table.tenantId, table.id),
    unique('memberships_tenant_id_user_id_key').on(table.tenantId, table.userId),
    unique('memberships_tenant_id_staff_number_key').on(table.tenantId, table.staffNumber),
  ],
);

/** PLT-09: (user, role, station or company). Revoking sets revoked_at; rows are kept. */
export const roleAssignments = pgTable(
  'role_assignments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    membershipId: uuid('membership_id').notNull(),
    role: text('role').notNull(),
    /** null = company-wide. */
    stationId: uuid('station_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid('created_by'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedBy: uuid('revoked_by'),
  },
  (table) => [
    foreignKey({
      name: 'role_assignments_membership_fk',
      columns: [table.tenantId, table.membershipId],
      foreignColumns: [memberships.tenantId, memberships.id],
    }),
    foreignKey({
      name: 'role_assignments_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
  ],
);

export interface InvitedRole {
  role: string;
  stationId: string | null;
}

/**
 * PLT-04 staff invitations: by email link (token) or by an 8-character code for staff without
 * email. Only hashes of the token and code are stored. Better Auth's `invitation` model, though its
 * invitation endpoints are disabled: ours check permissions, limits and stations.
 */
export const invitations = pgTable(
  'invitations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    email: text('email'),
    name: text('name'),
    /** ONB-03: for the person once they join; cleared when the invitation is used or revoked. */
    phone: text('phone'),
    whatsapp: text('whatsapp'),
    /** Better Auth field; always 'member'. The roles granted on acceptance are in `roles`. */
    role: text('role').notNull().default('member'),
    // Defaulted only because Better Auth checks it can insert; our invitations always set roles and a
    // CHECK requires at least one.
    roles: jsonb('roles').$type<InvitedRole[]>().notNull().default([]),
    /** pending, accepted or revoked; a pending invitation past expires_at is expired. */
    status: text('status').notNull().default('pending'),
    tokenHash: text('token_hash'),
    codeHash: text('code_hash'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    inviterId: uuid('inviter_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    acceptedMembershipId: uuid('accepted_membership_id'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedBy: uuid('revoked_by'),
  },
  (table) => [
    unique('invitations_tenant_id_token_hash_key').on(table.tenantId, table.tokenHash),
    unique('invitations_tenant_id_code_hash_key').on(table.tenantId, table.codeHash),
  ],
);

/**
 * A registered shared device (PLT-05, DEV-01), bound to one tenant and one station. The device proves
 * itself with its id and a secret, stored hashed. Revoking sets revoked_at; the row stays (DEV-S4).
 */
export const devices = pgTable(
  'devices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    name: text('name').notNull(),
    secretHash: text('secret_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedBy: uuid('revoked_by'),
    /** DEV-S3: the last time the device fetched a sync token or uploaded changes. */
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    /**
     * DEV-04: server time minus device time at the device's last sync, in milliseconds (positive when
     * the device clock is behind). null until a device sends its clock.
     */
    clockOffsetMs: bigint('clock_offset_ms', { mode: 'number' }),
    /** ROLE-05: as of when the device says it has kept what the people on it may do. null from an older app. */
    peopleKnownAt: timestamp('people_known_at', { withTimezone: true }),
    /** DEV-10: what the device reported at its last contact. null until it reports. */
    pendingUploads: integer('pending_uploads'),
    appVersion: text('app_version'),
    batteryPercent: smallint('battery_percent'),
    /**
     * POS-08: a short number for the device, unique in the business, set by the database when the device
     * is registered. A device registered again is a new device with a new code.
     */
    code: integer('code'),
  },
  (table) => [
    unique('devices_tenant_id_id_key').on(table.tenantId, table.id),
    unique('devices_code_key').on(table.tenantId, table.code),
    foreignKey({
      name: 'devices_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
  ],
);

/**
 * DEV-01: a one-time code a manager makes on the web for one station; the app turns it into a
 * device. Only the code's hash is stored. A code works once, for 15 minutes.
 */
export const deviceRegistrations = pgTable(
  'device_registrations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    /** The name the device gets, e.g. "Pump island tablet". */
    name: text('name').notNull(),
    /**
     * sha256 of the code. Unique across tenants: the app sends only the code, so the code alone must
     * name one tenant (policy registration_code_lookup).
     */
    codeHash: text('code_hash').notNull(),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    deviceId: uuid('device_id'),
  },
  (table) => [
    unique('device_registrations_code_hash_key').on(table.codeHash),
    foreignKey({
      name: 'device_registrations_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'device_registrations_device_fk',
      columns: [table.tenantId, table.deviceId],
      foreignColumns: [devices.tenantId, devices.id],
    }),
  ],
);

/** PLT-05 / PLT-06: one PIN per membership, hashed with scrypt. */
export const staffPins = pgTable(
  'staff_pins',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    membershipId: uuid('membership_id').notNull(),
    pinHash: text('pin_hash').notNull(),
    /** PLT-06: after a manager's reset the staff member must choose a new PIN at next sign-in. */
    mustChange: boolean('must_change').notNull().default(false),
    setAt: timestamp('set_at', { withTimezone: true }).notNull().defaultNow(),
    setBy: uuid('set_by'),
  },
  (table) => [
    unique('staff_pins_membership_id_key').on(table.membershipId),
    foreignKey({
      name: 'staff_pins_membership_fk',
      columns: [table.tenantId, table.membershipId],
      foreignColumns: [memberships.tenantId, memberships.id],
    }),
  ],
);

/** PLT-05: wrong PINs per staff member per device; locked until a manager unlocks it. */
export const pinLockouts = pgTable(
  'pin_lockouts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    membershipId: uuid('membership_id').notNull(),
    deviceId: uuid('device_id').notNull(),
    failedCount: integer('failed_count').notNull().default(0),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('pin_lockouts_membership_id_device_id_key').on(table.membershipId, table.deviceId),
    foreignKey({
      name: 'pin_lockouts_membership_fk',
      columns: [table.tenantId, table.membershipId],
      foreignColumns: [memberships.tenantId, memberships.id],
    }),
    foreignKey({
      name: 'pin_lockouts_device_fk',
      columns: [table.tenantId, table.deviceId],
      foreignColumns: [devices.tenantId, devices.id],
    }),
  ],
);
