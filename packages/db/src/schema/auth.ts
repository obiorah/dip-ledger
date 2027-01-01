import {
  bigint,
  boolean,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

// Identity tables used by Better Auth (PLT-03, PLT-08). They are global, not tenant data: one person
// has one login across every tenant they belong to (PLT-S5), and a sign-in has to find the user before
// any tenant is known. They are listed in NON_TENANT_TABLES with that reason. Tenant-scoped code
// reaches a user only through a membership in its tenant; never list users without one.
//
// Property names are the field names Better Auth uses, so its Drizzle adapter needs no mapping;
// column names follow our snake_case convention.

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
};

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  /**
   * Staff without an email address (PLT-S3) get `<user id>@no-email.dipledger.invalid`; the mailer
   * never sends to `.invalid`. See docs/adr/0002-auth-and-tenancy.md.
   */
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  /**
   * ONB-01, ONB-03: for calls, in the form +2348031234567; not proved, and never messaged by the system. One kept
   * from before that could not be read stays as it was typed, and is asked for again.
   */
  phone: text('phone'),
  whatsapp: text('whatsapp'),
  /** ONB-03: the line on Home asking for the numbers was put away, or answered. */
  numbersAskClosedAt: timestamp('numbers_ask_closed_at', { withTimezone: true }),
  /** PLT-03: failed sign-ins since the last success or lock. */
  failedSignInCount: integer('failed_sign_in_count').notNull().default(0),
  /** PLT-03: sign-in is refused until this time. */
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  ...timestamps,
});

/**
 * NFR-08: whether a person may be called or messaged about offers: each answer a new row, with the words they saw.
 * The newest counts; none is a no. It belongs to the person, as their numbers do (NON_TENANT_TABLES).
 */
export const marketingAnswers = pgTable(
  'marketing_answers',
  {
    seq: bigint('seq', { mode: 'bigint' }).primaryKey().generatedAlwaysAsIdentity(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    agreed: boolean('agreed').notNull(),
    wording: text('wording').notNull(),
    answeredAt: timestamp('answered_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('marketing_answers_user_idx').on(table.userId, table.seq)],
);

export const sessions = pgTable('sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  token: text('token').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  /**
   * PLT-08: the tenant this session works in, set through /auth/organization/set-active after a
   * membership check, and used as the RLS context on every request. No foreign key: a reference into
   * a tenant table must carry tenant_id (rls-check rule 4), and this column is that tenant id.
   */
  activeTenantId: uuid('active_tenant_id'),
  /** PLT-05: set for a shared-device session; the device row lives in the tenant (devices). */
  deviceId: uuid('device_id'),
  ...timestamps,
});

export const accounts = pgTable('accounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
  refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
  scope: text('scope'),
  /** Password hash (scrypt, by Better Auth). Never returned by any endpoint. */
  password: text('password'),
  ...timestamps,
});

/** Short-lived codes: email sign-in codes (PLT-03) and password resets. */
export const verifications = pgTable('verifications', {
  id: uuid('id').primaryKey().defaultRandom(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  ...timestamps,
});
