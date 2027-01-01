import { sql } from 'drizzle-orm';
import {
  bigint,
  date,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { stations } from './staff.js';
import { tenants } from './tenants.js';

// RPT-09 (P1.7, ADR 0025): the business's bank accounts and the cash taken to them.

const tenantId = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id);
const at = (name: string) => timestamp(name, { withTimezone: true });
const kobo = (name: string) => bigint(name, { mode: 'bigint' });

/**
 * RPT-09: a bank account of the business, named so that people know it. Only the last four digits of its number
 * are kept. A setting: renamed and archived, never deleted.
 */
export const bankAccounts = pgTable(
  'bank_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    bankName: text('bank_name').notNull(),
    /** What the business calls it, such as "Main account". */
    name: text('name').notNull(),
    lastDigits: text('last_digits'),
    archivedAt: at('archived_at'),
    createdBy: uuid('created_by').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (table) => [
    unique('bank_accounts_tenant_id_id_key').on(table.tenantId, table.id),
    uniqueIndex('bank_accounts_name_key')
      .on(table.tenantId, sql`lower(${table.bankName})`, sql`lower(${table.name})`)
      .where(sql`${table.archivedAt} IS NULL`),
  ],
);

/**
 * RPT-09: cash of one station paid into a bank account, for the trading days in lodgement_days. Never changed: a
 * wrong one is reversed (lodgement_reversals) and recorded again. Its id comes from the browser, so a retry is
 * the same lodgement.
 */
export const lodgements = pgTable(
  'lodgements',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    bankAccountId: uuid('bank_account_id').notNull(),
    amountKobo: kobo('amount_kobo').notNull(),
    /** The teller number or the bank's reference. */
    reference: text('reference').notNull(),
    /** The day on the slip. */
    lodgedOn: date('lodged_on').notNull(),
    note: text('note'),
    /** The trading day it was recorded on. */
    tradingDay: date('trading_day').notNull(),
    createdBy: uuid('created_by').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (table) => [
    unique('lodgements_tenant_id_station_id_id_key').on(table.tenantId, table.stationId, table.id),
    index('lodgements_station_day_idx').on(table.tenantId, table.stationId, table.lodgedOn),
    foreignKey({
      name: 'lodgements_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'lodgements_bank_account_fk',
      columns: [table.tenantId, table.bankAccountId],
      foreignColumns: [bankAccounts.tenantId, bankAccounts.id],
    }),
  ],
);

/** RPT-09: the trading days a lodgement is for, and how much of it went to each. They add up to its amount. */
export const lodgementDays = pgTable(
  'lodgement_days',
  {
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    lodgementId: uuid('lodgement_id').notNull(),
    coveredDay: date('covered_day').notNull(),
    amountKobo: kobo('amount_kobo').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'lodgement_days_pkey',
      columns: [table.tenantId, table.lodgementId, table.coveredDay],
    }),
    index('lodgement_days_day_idx').on(table.tenantId, table.stationId, table.coveredDay),
    foreignKey({
      name: 'lodgement_days_lodgement_fk',
      columns: [table.tenantId, table.stationId, table.lodgementId],
      foreignColumns: [lodgements.tenantId, lodgements.stationId, lodgements.id],
    }),
  ],
);

/** RPT-09: a wrong lodgement, taken back with a reason. It counts nowhere from then on. */
export const lodgementReversals = pgTable(
  'lodgement_reversals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    lodgementId: uuid('lodgement_id').notNull(),
    reason: text('reason').notNull(),
    tradingDay: date('trading_day').notNull(),
    reversedBy: uuid('reversed_by').notNull(),
    reversedAt: at('reversed_at').notNull().defaultNow(),
  },
  (table) => [
    unique('lodgement_reversals_lodgement_key').on(table.tenantId, table.lodgementId),
    foreignKey({
      name: 'lodgement_reversals_lodgement_fk',
      columns: [table.tenantId, table.stationId, table.lodgementId],
      foreignColumns: [lodgements.tenantId, lodgements.stationId, lodgements.id],
    }),
  ],
);
