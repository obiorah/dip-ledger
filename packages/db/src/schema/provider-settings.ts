import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

// ADM-09, ADR 0032: the Paystack and ZeptoMail settings a platform admin enters. Each change is a new row, and the
// latest one is in use. app_user cannot read either table, app_console cannot read a secret, and app_keys, which the
// API and the worker use for this alone, reads both tables and nothing else.

const at = (name: string) => timestamp(name, { withTimezone: true });

/** What is not secret about a provider's settings. */
export interface ProviderDetails {
  publicKey?: string;
  /** The last four characters of the webhook signing secret, where there is one. */
  signingLast4?: string;
  host?: string;
  port?: number;
  user?: string;
  senderName?: string;
  senderAddress?: string;
  replyTo?: string;
}

export const providerSettings = pgTable(
  'provider_settings',
  {
    id: uuid('id').primaryKey(),
    seq: bigint('seq', { mode: 'bigint' }).notNull().unique().generatedAlwaysAsIdentity(),
    provider: text('provider').$type<'paystack' | 'email'>().notNull(),
    /** environment: an admin went back to what the server's environment says. */
    source: text('source').$type<'console' | 'environment'>().notNull(),
    /** Paystack's, read from the key. */
    mode: text('mode').$type<'test' | 'live'>(),
    details: jsonb('details').$type<ProviderDetails>().notNull(),
    /** AES-256-GCM, bound to this row. */
    secretEncrypted: text('secret_encrypted'),
    secretLast4: text('secret_last4'),
    createdBy: uuid('created_by').notNull(),
    createdByEmail: text('created_by_email').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('provider_settings_latest_idx').on(table.provider, table.seq),
    check('provider_settings_provider', sql`provider IN ('paystack', 'email')`),
    check('provider_settings_mode', sql`mode IN ('test', 'live')`),
    check(
      'provider_settings_source',
      sql`(source = 'console' AND secret_encrypted IS NOT NULL AND secret_last4 IS NOT NULL
           AND (provider <> 'paystack' OR mode IS NOT NULL)) OR (source = 'environment' AND secret_encrypted IS NULL)`,
    ),
  ],
);

/** The last time each of these happened, for the settings page. Never an address, a name or a secret. */
export const providerStatus = pgTable(
  'provider_status',
  {
    provider: text('provider').$type<'paystack' | 'email'>().notNull(),
    event: text('event').$type<'webhook' | 'sent' | 'failed'>().notNull(),
    at: at('at').notNull(),
    detail: text('detail'),
  },
  (table) => [primaryKey({ columns: [table.provider, table.event] })],
);
