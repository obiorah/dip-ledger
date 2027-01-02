import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { plans } from './plans.js';
import { stations } from './staff.js';
import { tenants } from './tenants.js';

// The platform console (ADM-01 to ADM-04, ADM-11, ONB-06, ADR 0031).
//
// Platform admins are not users of any tenant: they have their own accounts and sessions, which app_user cannot read.
// Property names of the first five tables are Better Auth's, as in auth.ts.

const at = (name: string) => timestamp(name, { withTimezone: true });
const timestamps = {
  createdAt: at('created_at').notNull().defaultNow(),
  updatedAt: at('updated_at').notNull().defaultNow(),
};
const adminId = () =>
  uuid('user_id')
    .notNull()
    .references(() => platformAdmins.id);

export const platformAdmins = pgTable('platform_admins', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(true),
  image: text('image'),
  /** ADM-01: set by the first right code. Without it the console shows nothing but the page to set it up. */
  twoFactorEnabled: boolean('two_factor_enabled').notNull().default(false),
  failedSignInCount: integer('failed_sign_in_count').notNull().default(0),
  lockedUntil: at('locked_until'),
  /** The last code that signed them in, hashed: a code works once. */
  lastCodeHash: text('last_code_hash'),
  deactivatedAt: at('deactivated_at'),
  ...timestamps,
});

export const platformAdminSessions = pgTable('platform_admin_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: adminId(),
  token: text('token').notNull().unique(),
  expiresAt: at('expires_at').notNull(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  ...timestamps,
});

export const platformAdminAccounts = pgTable('platform_admin_accounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: adminId(),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: at('access_token_expires_at'),
  refreshTokenExpiresAt: at('refresh_token_expires_at'),
  scope: text('scope'),
  /** Password hash (scrypt, by Better Auth). */
  password: text('password'),
  ...timestamps,
});

export const platformAdminVerifications = pgTable('platform_admin_verifications', {
  id: uuid('id').primaryKey().defaultRandom(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: at('expires_at').notNull(),
  ...timestamps,
});

/** The TOTP secret and the recovery codes, both encrypted by Better Auth. */
export const platformAdminTwoFactors = pgTable('platform_admin_two_factors', {
  id: uuid('id').primaryKey().defaultRandom(),
  secret: text('secret').notNull(),
  backupCodes: text('backup_codes').notNull(),
  userId: adminId().unique(),
  verified: boolean('verified').notNull().default(true),
  failedVerificationCount: integer('failed_verification_count').notNull().default(0),
  lockedUntil: at('locked_until'),
});

/**
 * The console's own audit log: append-only. app_user may add to it and not read it, so what an admin does to a
 * tenant is logged here in the transaction that does it (hard rule 4).
 */
export const platformAdminLog = pgTable(
  'platform_admin_log',
  {
    seq: bigint('seq', { mode: 'bigint' }).primaryKey().generatedAlwaysAsIdentity(),
    /** null for the command on the server that makes admins. */
    adminId: uuid('admin_id'),
    adminEmail: text('admin_email'),
    action: text('action').notNull(),
    tenantId: uuid('tenant_id'),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    before: jsonb('before'),
    after: jsonb('after'),
    reason: text('reason'),
    at: at('at').notNull().defaultNow(),
  },
  (table) => [index('platform_admin_log_tenant_idx').on(table.tenantId, table.seq)],
);

/** ONB-06: a station's licence as uploaded. The latest row of a station says where its verification stands. */
export const stationLicences = pgTable(
  'station_licences',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    stationId: uuid('station_id').notNull(),
    /** The object's path inside the tenant's prefix. */
    objectPath: text('object_path').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'bigint' }).notNull(),
    status: text('status')
      .$type<'pending' | 'verified' | 'rejected'>()
      .notNull()
      .default('pending'),
    /** Why it was rejected, for the owner. */
    reason: text('reason'),
    uploadedBy: uuid('uploaded_by').notNull(),
    uploadedAt: at('uploaded_at').notNull().defaultNow(),
    /** The platform admin who decided. */
    decidedBy: uuid('decided_by'),
    decidedAt: at('decided_at'),
  },
  (table) => [
    foreignKey({
      name: 'station_licences_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    index('station_licences_station_idx').on(table.tenantId, table.stationId, table.uploadedAt),
    check('station_licences_rejected_why', sql`status <> 'rejected' OR reason IS NOT NULL`),
  ],
);

/**
 * ADM-11: one extra feature or higher limit for one tenant. A source of entitlements (BR-SUB-11) until it expires
 * or is ended, so it can only add. What it gives never changes: another value is another override.
 */
export const tenantOverrides = pgTable(
  'tenant_overrides',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    kind: text('kind').$type<'feature' | 'limit'>().notNull(),
    /** A feature or limit key of packages/domain. */
    key: text('key').notNull(),
    /** A limit's value, per station where the plan's is per station; null = unlimited, and null for a feature. */
    value: bigint('value', { mode: 'bigint' }),
    reason: text('reason').notNull(),
    expiresAt: at('expires_at'),
    createdBy: uuid('created_by').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
    endedBy: uuid('ended_by'),
    endedAt: at('ended_at'),
  },
  (table) => [
    unique('tenant_overrides_tenant_id_id_key').on(table.tenantId, table.id),
    index('tenant_overrides_tenant_idx').on(table.tenantId, table.createdAt),
  ],
);

/**
 * ADM-08: what Dip Ledger tells the businesses in the back office: a banner or a release note, to all or to those on
 * one plan, between two days. The words never change; one with a mistake is stopped and written again.
 */
export const announcements = pgTable(
  'announcements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').$type<'banner' | 'release_note'>().notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    /** null = every business. */
    planId: uuid('plan_id').references(() => plans.id),
    startsAt: at('starts_at').notNull(),
    endsAt: at('ends_at').notNull(),
    createdBy: uuid('created_by').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
    stoppedBy: uuid('stopped_by'),
    stoppedAt: at('stopped_at'),
  },
  () => [
    check('announcements_kind', sql`kind IN ('banner', 'release_note')`),
    check('announcements_dates', sql`ends_at > starts_at`),
  ],
);

/**
 * ADM-06: what the owner opened to Dip Ledger's support, and until when. Looking ('read') and changing ('write') are
 * separate grants. Nothing runs when one ends: it is asked on every request. Only its end can be written.
 */
export const supportGrants = pgTable(
  'support_grants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    access: text('access').$type<'read' | 'write'>().notNull(),
    grantedBy: uuid('granted_by').notNull(),
    grantedAt: at('granted_at').notNull().defaultNow(),
    expiresAt: at('expires_at').notNull(),
    endedBy: uuid('ended_by'),
    endedAt: at('ended_at'),
  },
  (table) => [
    unique('support_grants_tenant_id_id_key').on(table.tenantId, table.id),
    index('support_grants_tenant_idx').on(table.tenantId, table.expiresAt),
    check('support_grants_access', sql`access IN ('read', 'write')`),
    // ADM-06: 24 hours at most, whatever the code above it says.
    check('support_grants_hours', sql`expires_at <= granted_at + interval '24 hours'`),
  ],
);

/**
 * NFR-08: what a person asked Dip Ledger about their personal data, and the day by which it must be answered. Only the
 * console reads it. What was asked never changes; the answer is written once.
 */
export const privacyRequests = pgTable(
  'privacy_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind')
      .$type<'copy' | 'correct' | 'erase' | 'stop' | 'complaint' | 'other'>()
      .notNull(),
    personName: text('person_name').notNull(),
    contact: text('contact').notNull(),
    /** As they wrote it: whoever asks may belong to no business here. */
    business: text('business'),
    details: text('details'),
    receivedOn: date('received_on').notNull(),
    dueOn: date('due_on').notNull(),
    createdBy: uuid('created_by').notNull(),
    createdByEmail: text('created_by_email').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
    answeredAt: at('answered_at'),
    answeredBy: uuid('answered_by'),
    answeredByEmail: text('answered_by_email'),
    answer: text('answer'),
  },
  () => [
    check(
      'privacy_requests_answer',
      sql`(answered_at IS NULL) = (answer IS NULL) AND (answered_at IS NULL) = (answered_by IS NULL)`,
    ),
  ],
);
