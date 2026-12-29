import { sql } from 'drizzle-orm';
import {
  bigint,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { tillClosings, tillSessions } from './mart.js';
import { shiftDeclarations, shifts } from './shifts.js';
import { stations } from './staff.js';
import { tenants } from './tenants.js';

// EXP1-01 to EXP1-06 (P1.6): a station's expenses. Devices make expenses offline, so their ids and `made_at`
// come from the device (its server-corrected time, DEV-04). An expense and every decision about it are
// append-only (hard rule 4): a correction is a withdrawal before the decision, or a reversal after approval.

const tenantId = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id);
const at = (name: string) => timestamp(name, { withTimezone: true });
const kobo = (name: string) => bigint(name, { mode: 'bigint' });

/**
 * EXP1-01: the business's expense categories, preset ones from domain PRESET_EXPENSE_CATEGORIES and its own.
 * Settings, not a ledger: the owner renames and archives them (audited); an expense keeps its category.
 */
export const expenseCategories = pgTable(
  'expense_categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    /** operational or administrative. */
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    /** The preset it began as; null for one the owner added. */
    presetKey: text('preset_key'),
    archivedAt: at('archived_at'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (table) => [
    unique('expense_categories_tenant_id_id_key').on(table.tenantId, table.id),
    unique('expense_categories_preset_key').on(table.tenantId, table.presetKey),
  ],
);

/**
 * EXP1-02: a station's auto-approve limit and its single named approver, from a moment on. Append-only, so
 * an expense is judged by the limit in force when it was made (CTO, 28 Dec 2026). With no row, the domain
 * default (₦20,000) and no named approver.
 */
export const expenseSettings = pgTable(
  'expense_settings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    autoApproveLimitKobo: kobo('auto_approve_limit_kobo').notNull(),
    /** TODO(PRD-GAP): one per station who holds expense.approve there; null means the owners. */
    approverId: uuid('approver_id'),
    effectiveFrom: at('effective_from').notNull().defaultNow(),
    setBy: uuid('set_by').notNull(),
  },
  (table) => [
    foreignKey({
      name: 'expense_settings_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    index('expense_settings_station_idx').on(table.tenantId, table.stationId, table.effectiveFrom),
  ],
);

/**
 * EXP1-01: one expense. Paid from shift cash it names the shift; from till cash, the till (a forecourt till's
 * expense belongs to its shift, so it names the shift as well).
 */
export const expenses = pgTable(
  'expenses',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    categoryId: uuid('category_id').notNull(),
    amountKobo: kobo('amount_kobo').notNull(),
    payee: text('payee').notNull(),
    /** shift_cash, till_cash, bank_transfer or card. */
    source: text('source').notNull(),
    shiftId: uuid('shift_id'),
    tillSessionId: uuid('till_session_id'),
    /** The day the money was spent, as entered. */
    spentOn: date('spent_on').notNull(),
    note: text('note'),
    /** When it was made on the device or in the back office. */
    madeAt: at('made_at').notNull(),
    /** BR-NUM-04. */
    tradingDay: date('trading_day').notNull(),
    /** EXP1-02: the station's auto-approve limit in force at `made_at`. */
    limitKobo: kobo('limit_kobo').notNull(),
    createdBy: uuid('created_by').notNull(),
    /** null when made in the back office. */
    deviceId: uuid('device_id'),
    receivedAt: at('received_at').notNull().defaultNow(),
    /** Set when devices no longer need it; only its download depends on it. */
    offDeviceAt: at('off_device_at'),
  },
  (table) => [
    unique('expenses_tenant_id_station_id_id_key').on(table.tenantId, table.stationId, table.id),
    foreignKey({
      name: 'expenses_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'expenses_category_fk',
      columns: [table.tenantId, table.categoryId],
      foreignColumns: [expenseCategories.tenantId, expenseCategories.id],
    }),
    foreignKey({
      name: 'expenses_shift_fk',
      columns: [table.tenantId, table.stationId, table.shiftId],
      foreignColumns: [shifts.tenantId, shifts.stationId, shifts.id],
    }),
    foreignKey({
      name: 'expenses_till_fk',
      columns: [table.tenantId, table.stationId, table.tillSessionId],
      foreignColumns: [tillSessions.tenantId, tillSessions.stationId, tillSessions.id],
    }),
    index('expenses_station_day_idx').on(table.tenantId, table.stationId, table.tradingDay),
    index('expenses_shift_idx')
      .on(table.tenantId, table.shiftId)
      .where(sql`${table.shiftId} IS NOT NULL`),
    index('expenses_till_idx')
      .on(table.tenantId, table.tillSessionId)
      .where(sql`${table.tillSessionId} IS NOT NULL`),
  ],
);

/**
 * EXP1-02, EXP1-03: what was decided about an expense. Step 1 is the decision: auto_approved, approved,
 * self_approved (BR-APR-04), rejected, or withdrawn by its maker. Step 2 is only `reversed`, of an approval,
 * with a reason. TODO(PRD-GAP): corrections are the CTO's default of 28 Dec 2026.
 */
export const expenseDecisions = pgTable(
  'expense_decisions',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    expenseId: uuid('expense_id').notNull(),
    step: integer('step').notNull(),
    decision: text('decision').notNull(),
    reason: text('reason'),
    /** The maker for auto_approved; whoever decided otherwise. */
    decidedBy: uuid('decided_by').notNull(),
    decidedByName: text('decided_by_name'),
    decidedAt: at('decided_at').notNull(),
    /** null when decided in the back office or by the server. */
    deviceId: uuid('device_id'),
    receivedAt: at('received_at').notNull().defaultNow(),
  },
  (table) => [
    unique('expense_decisions_step_key').on(table.tenantId, table.expenseId, table.step),
    unique('expense_decisions_tenant_id_expense_id_id_key').on(
      table.tenantId,
      table.expenseId,
      table.id,
    ),
    foreignKey({
      name: 'expense_decisions_expense_fk',
      columns: [table.tenantId, table.stationId, table.expenseId],
      foreignColumns: [expenses.tenantId, expenses.stationId, expenses.id],
    }),
  ],
);

/**
 * EXP1-03 (CTO, 28 Dec 2026): an expense approved or reversed after its shift or till was counted. The count
 * is never edited; this says which expense changed the expected cash, by how much, and the figures after it.
 */
export const expenseCashChanges = pgTable(
  'expense_cash_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    expenseId: uuid('expense_id').notNull(),
    decisionId: uuid('decision_id').notNull(),
    shiftId: uuid('shift_id'),
    /** The shift's count this follows. */
    declarationId: uuid('declaration_id'),
    tillSessionId: uuid('till_session_id'),
    /** The till's count this follows. */
    tillClosingId: uuid('till_closing_id'),
    /** Below zero when an approval lowered the expected cash; above when a reversal put it back. */
    changeKobo: kobo('change_kobo').notNull(),
    expectedCashKobo: kobo('expected_cash_kobo').notNull(),
    varianceKobo: kobo('variance_kobo').notNull(),
    /** The band the shift or till then needed; it decides who approves one still waiting. */
    band: text('band').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'expense_cash_changes_expense_fk',
      columns: [table.tenantId, table.stationId, table.expenseId],
      foreignColumns: [expenses.tenantId, expenses.stationId, expenses.id],
    }),
    foreignKey({
      name: 'expense_cash_changes_declaration_fk',
      columns: [table.tenantId, table.stationId, table.shiftId, table.declarationId],
      foreignColumns: [
        shiftDeclarations.tenantId,
        shiftDeclarations.stationId,
        shiftDeclarations.shiftId,
        shiftDeclarations.id,
      ],
    }),
    foreignKey({
      name: 'expense_cash_changes_decision_fk',
      columns: [table.tenantId, table.expenseId, table.decisionId],
      foreignColumns: [expenseDecisions.tenantId, expenseDecisions.expenseId, expenseDecisions.id],
    }),
    foreignKey({
      name: 'expense_cash_changes_till_closing_fk',
      columns: [table.tenantId, table.stationId, table.tillSessionId, table.tillClosingId],
      foreignColumns: [
        tillClosings.tenantId,
        tillClosings.stationId,
        tillClosings.tillSessionId,
        tillClosings.id,
      ],
    }),
    index('expense_cash_changes_shift_idx').on(table.tenantId, table.shiftId),
    index('expense_cash_changes_till_idx').on(table.tenantId, table.tillSessionId),
  ],
);
