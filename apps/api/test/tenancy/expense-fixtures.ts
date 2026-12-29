// PLT-01 cross-tenant suite for expenses (EXP1-01 to EXP1-06). An expense, its decisions, the limits and the
// changes to expected cash are append-only for the battery; categories are settings the owner renames.
import { randomUUID } from 'node:crypto';
import type { AdminClient } from '@dip-ledger/db/testing';
import type { TableFixture, TenantRefs } from './fixtures.js';

/** A category, an expense from the ref shift's cash and its approval. */
export interface ExpenseRefs {
  categoryId: string;
  expenseId: string;
  decisionId: string;
}

function exp(refs: TenantRefs | undefined): TenantRefs & { expenses: ExpenseRefs } {
  if (!refs?.expenses)
    throw new Error('This fixture needs the expense refs from createExpenseRefs');
  return refs as TenantRefs & { expenses: ExpenseRefs };
}

const expenseRow = (
  tenantId: string,
  refs: TenantRefs & { expenses: ExpenseRefs },
  id: string,
) => ({
  id,
  tenant_id: tenantId,
  station_id: refs.stationId,
  category_id: refs.expenses.categoryId,
  amount_kobo: '1500000',
  payee: 'Battery payee',
  source: 'shift_cash',
  shift_id: refs.shiftId,
  spent_on: '2026-12-19',
  made_at: '2026-12-19T10:00:00Z',
  trading_day: '2026-12-19',
  limit_kobo: '2000000',
  created_by: refs.userId,
  device_id: refs.deviceId,
});

export const EXPENSE_FIXTURES: Record<string, TableFixture> = {
  expense_categories: {
    column: 'tenant_id',
    noDelete: true,
    values: (tenantId) => ({
      tenant_id: tenantId,
      kind: 'operational',
      name: `Battery category ${randomUUID().slice(0, 8)}`,
    }),
  },
  expense_settings: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      station_id: exp(refs).stationId,
      auto_approve_limit_kobo: '2000000',
      set_by: exp(refs).userId,
    }),
  },
  expenses: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => expenseRow(tenantId, exp(refs), randomUUID()),
  },
  expense_decisions: {
    column: 'tenant_id',
    appendOnly: true,
    // Step 2 of the ref expense: its reversal (step 1, the approval, is in the refs).
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: exp(refs).stationId,
      expense_id: exp(refs).expenses.expenseId,
      step: 2,
      decision: 'reversed',
      reason: 'Battery',
      decided_by: exp(refs).userId,
      decided_at: '2026-12-19T12:00:00Z',
    }),
  },
  expense_cash_changes: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      station_id: exp(refs).stationId,
      expense_id: exp(refs).expenses.expenseId,
      decision_id: exp(refs).expenses.decisionId,
      shift_id: exp(refs).shiftId,
      declaration_id: exp(refs).closingId,
      change_kobo: '-1500000',
      expected_cash_kobo: '0',
      variance_kobo: '0',
      band: 'automatic',
    }),
  },
};

export async function createExpenseRefs(
  admin: AdminClient,
  tenantId: string,
  refs: TenantRefs,
): Promise<ExpenseRefs> {
  const ids: ExpenseRefs = {
    categoryId: randomUUID(),
    expenseId: randomUUID(),
    decisionId: randomUUID(),
  };
  const insert = (table: string, row: Record<string, unknown>) =>
    admin.query(
      `INSERT INTO ${table} (${Object.keys(row).join(', ')})
       VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`)})`,
      Object.values(row),
    );
  await insert('expense_categories', {
    id: ids.categoryId,
    tenant_id: tenantId,
    kind: 'operational',
    name: 'Ref category',
  });
  const withRefs = { ...refs, expenses: ids };
  await insert('expenses', expenseRow(tenantId, withRefs, ids.expenseId));
  await insert('expense_decisions', {
    id: ids.decisionId,
    tenant_id: tenantId,
    station_id: refs.stationId,
    expense_id: ids.expenseId,
    step: 1,
    decision: 'approved',
    decided_by: refs.userId,
    decided_at: '2026-12-19T11:00:00Z',
  });
  return ids;
}
