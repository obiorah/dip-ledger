import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * ONB-01: a sign-up waiting for its emailed code. No tenant and no user exist until the code proves the
 * address, so this is platform data (NON_TENANT_TABLES). Only the sign-up service reads it, by id or by
 * address. The password is a scrypt hash and is cleared once used; old rows are deleted.
 */
export const signups = pgTable(
  'signups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Lower case. */
    email: text('email').notNull(),
    name: text('name').notNull(),
    phone: text('phone').notNull(),
    whatsapp: text('whatsapp'),
    /** NFR-08: the marketing box and the words beside it, kept with the person once the code is right. */
    marketingAgreed: boolean('marketing_agreed').notNull().default(false),
    marketingWording: text('marketing_wording'),
    /** NFR-08: the versions of the texts accepted with the form; `created_at` is when. null before that was asked. */
    accepted: jsonb('accepted').$type<Record<'privacy' | 'terms' | 'processing', string>>(),
    passwordHash: text('password_hash'),
    businessName: text('business_name').notNull(),
    stationCount: integer('station_count').notNull(),
    codeHash: text('code_hash').notNull(),
    codeExpiresAt: timestamp('code_expires_at', { withTimezone: true }).notNull(),
    /** Tries at the code now waiting; a new code starts again from 0. */
    tries: integer('tries').notNull().default(0),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('signups_email_idx').on(table.email)],
);

/** ONB-01: one row per code sent, to hold an address to a few an hour whatever the sign-up. */
export const signupCodes = pgTable(
  'signup_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('signup_codes_email_sent_at_idx').on(table.email, table.sentAt)],
);
