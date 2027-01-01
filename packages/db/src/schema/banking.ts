import { sql } from 'drizzle-orm';
import {
  bigint,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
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
    /** RPT-09: the columns chosen for its last statement and the headings they were chosen for. */
    statementLayout: jsonb('statement_layout'),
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

/**
 * RPT-09 (ADR 0026): a bank statement read into lines, all of it or nothing. Never changed: one imported by mistake is
 * taken back whole (bank_statement_reversals). Its id comes from the browser, so a retry is the same import.
 */
export const bankStatements = pgTable(
  'bank_statements',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    bankAccountId: uuid('bank_account_id').notNull(),
    fileName: text('file_name').notNull(),
    /** The first and last day of the lines in the file, also of those that were imported before. */
    fromDay: date('from_day').notNull(),
    toDay: date('to_day').notNull(),
    linesInFile: integer('lines_in_file').notNull(),
    linesAdded: integer('lines_added').notNull(),
    tradingDay: date('trading_day').notNull(),
    createdBy: uuid('created_by').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (table) => [
    unique('bank_statements_tenant_id_id_key').on(table.tenantId, table.id),
    index('bank_statements_account_idx').on(table.tenantId, table.bankAccountId, table.fromDay),
    foreignKey({
      name: 'bank_statements_account_fk',
      columns: [table.tenantId, table.bankAccountId],
      foreignColumns: [bankAccounts.tenantId, bankAccounts.id],
    }),
  ],
);

/** RPT-09: a line of a statement, as the bank wrote it: customers' names and amounts. Never changed. */
export const bankStatementLines = pgTable(
  'bank_statement_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    bankAccountId: uuid('bank_account_id').notNull(),
    statementId: uuid('statement_id').notNull(),
    /** Its row in the file. */
    fileRow: integer('file_row').notNull(),
    lineDay: date('line_day').notNull(),
    /** Money in is above zero, money out below. */
    amountKobo: kobo('amount_kobo').notNull(),
    narration: text('narration').notNull(),
    reference: text('reference'),
  },
  (table) => [
    unique('bank_statement_lines_tenant_id_id_key').on(table.tenantId, table.id),
    index('bank_statement_lines_account_day_idx').on(
      table.tenantId,
      table.bankAccountId,
      table.lineDay,
    ),
    index('bank_statement_lines_day_idx').on(table.tenantId, table.lineDay),
    index('bank_statement_lines_statement_idx').on(table.tenantId, table.statementId),
    foreignKey({
      name: 'bank_statement_lines_statement_fk',
      columns: [table.tenantId, table.statementId],
      foreignColumns: [bankStatements.tenantId, bankStatements.id],
    }),
  ],
);

/** RPT-09: a statement imported by mistake, such as into the wrong account. Its lines count nowhere from then on. */
export const bankStatementReversals = pgTable(
  'bank_statement_reversals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    statementId: uuid('statement_id').notNull(),
    reason: text('reason').notNull(),
    tradingDay: date('trading_day').notNull(),
    reversedBy: uuid('reversed_by').notNull(),
    reversedAt: at('reversed_at').notNull().defaultNow(),
  },
  (table) => [
    unique('bank_statement_reversals_statement_key').on(table.tenantId, table.statementId),
    foreignKey({
      name: 'bank_statement_reversals_statement_fk',
      columns: [table.tenantId, table.statementId],
      foreignColumns: [bankStatements.tenantId, bankStatements.id],
    }),
  ],
);

/**
 * RPT-09, BR-SHF-10: a line in the bank is the money of a transfer recorded at a station. It changes no sale, shift or
 * till. Undone by a row of bank_match_undos; a line has at most one match that is not undone.
 */
export const bankMatches = pgTable(
  'bank_matches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    lineId: uuid('line_id').notNull(),
    /**
     * fuel_sale, shop_payment (mart_sale_payments), or shift_total: the transfers of a shift recorded as totals,
     * which several lines make up.
     */
    recordKind: text('record_kind').notNull(),
    recordId: uuid('record_id').notNull(),
    stationId: uuid('station_id').notNull(),
    amountKobo: kobo('amount_kobo').notNull(),
    tradingDay: date('trading_day').notNull(),
    matchedBy: uuid('matched_by').notNull(),
    matchedAt: at('matched_at').notNull().defaultNow(),
  },
  (table) => [
    unique('bank_matches_tenant_id_id_key').on(table.tenantId, table.id),
    index('bank_matches_line_idx').on(table.tenantId, table.lineId),
    index('bank_matches_record_idx').on(table.tenantId, table.recordId),
    foreignKey({
      name: 'bank_matches_line_fk',
      columns: [table.tenantId, table.lineId],
      foreignColumns: [bankStatementLines.tenantId, bankStatementLines.id],
    }),
    foreignKey({
      name: 'bank_matches_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
  ],
);

/** RPT-09: a match taken back, at most once. */
export const bankMatchUndos = pgTable(
  'bank_match_undos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    matchId: uuid('match_id').notNull(),
    tradingDay: date('trading_day').notNull(),
    undoneBy: uuid('undone_by').notNull(),
    undoneAt: at('undone_at').notNull().defaultNow(),
  },
  (table) => [
    unique('bank_match_undos_match_key').on(table.tenantId, table.matchId),
    foreignKey({
      name: 'bank_match_undos_match_fk',
      columns: [table.tenantId, table.matchId],
      foreignColumns: [bankMatches.tenantId, bankMatches.id],
    }),
  ],
);
