import { column, Table } from '@powersync/react-native';

// EXP1-01 to EXP1-06 (P1.6): the expenses stream in infra/powersync/sync-config.yaml. Amounts are read back as
// text, so they never pass through a floating-point number (BR-NUM-01). Spread into sync/powersync.ts; the
// table this app writes is in expense-writable.ts, with its upload handler in apps/api.

/** EXP1-01: the business's expense categories, presets and its own. */
const expense_categories = new Table({
  tenant_id: column.text,
  kind: column.text,
  name: column.text,
  preset_key: column.text,
  archived_at: column.text,
});

/** EXP1-02: the station's auto-approve limits and named approver, each from when it took effect. */
const expense_settings = new Table({
  tenant_id: column.text,
  station_id: column.text,
  auto_approve_limit_kobo: column.text,
  approver_id: column.text,
  effective_from: column.text,
});

/** EXP1-01: the station's expenses, the server's and this device's own until they sync. */
const expenses = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    category_id: column.text,
    amount_kobo: column.text,
    payee: column.text,
    source: column.text,
    shift_id: column.text,
    till_session_id: column.text,
    spent_on: column.text,
    note: column.text,
    made_at: column.text,
    trading_day: column.text,
    limit_kobo: column.text,
    created_by: column.text,
  },
  { indexes: { made: ['made_at'] }, trackMetadata: true },
);

/** EXP1-02: decisions on the station's expenses: approved at once, approved, rejected and the rest. */
const expense_decisions = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    expense_id: column.text,
    step: column.integer,
    decision: column.text,
    reason: column.text,
    decided_by: column.text,
    decided_by_name: column.text,
    decided_at: column.text,
  },
  { indexes: { expense: ['expense_id'] } },
);

export const EXPENSE_TABLES = { expense_categories, expense_settings, expenses, expense_decisions };
