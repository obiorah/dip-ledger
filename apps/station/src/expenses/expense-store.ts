import { useEffect, useState } from 'react';
import {
  cashOut,
  expenseStatus,
  isCashSource,
  type ExpenseSetting,
  type ExpenseStatus,
} from '@dip-ledger/domain';
import { inOrder } from '../sync/in-order';
import { syncedTime } from '../sync/station-setup';
import type { WetStockDb } from '../wet-stock/wet-stock-store';
import { reportError } from '../error-reports';

// EXP1-01 to EXP1-06: the expense screen's view of the device's database. What it writes goes through the
// device outbox like every other record (StationApp's save); the receipt photo through the photo queue.

export type ExpenseSource = 'shift_cash' | 'till_cash' | 'bank_transfer' | 'card';

export interface ExpenseCategory {
  id: string;
  name: string;
  kind: string;
}

/** EXP1-01: a till open on this station, to pay an expense from its cash. */
export interface OpenTill {
  id: string;
  cashierId: string | null;
  cashierName: string | null;
  /** A forecourt till belongs to its shift. */
  shiftId: string | null;
  /** Told apart by when it opened when two open tills read the same (walk, 30 Dec). */
  openedAt?: Date | null;
}

export interface ExpenseState {
  id: string;
  categoryName: string;
  amountKobo: bigint;
  payee: string;
  source: ExpenseSource;
  /** EXP1-03: the shift whose cash paid it; a forecourt till's expense belongs to its shift. */
  shiftId: string | null;
  tillSessionId: string | null;
  spentOn: string;
  /** ISO time it was made on the phone. */
  madeAt: string;
  createdBy: string | null;
  /** The decisions' outcome; 'pending' until one syncs down. */
  status: ExpenseStatus;
  /** Approved at once, by the limit (or a sole owner's own). */
  automatic: boolean;
  /** Not yet uploaded. */
  pending: boolean;
}

export interface ExpenseSnapshot {
  stationId: string | null;
  categories: ExpenseCategory[];
  /** EXP1-02: the station's limits from when each took effect, for the phone's preview. */
  settings: ExpenseSetting[];
  tills: OpenTill[];
  /** Newest first. */
  expenses: ExpenseState[];
}

export interface ExpenseStore {
  watch(onChange: (snapshot: ExpenseSnapshot) => void): () => void;
}

/** EXP1-03, EXP1-04: what the shift's cash paid out, as this device knows it. */
export interface CashExpenseTotals {
  approvedKobo: bigint;
  pendingKobo: bigint;
  rejectedKobo: bigint;
}

/** EXP1-03: the cash expenses of a shift, its forecourt till's among them. */
export function shiftCashOut(
  expenses: readonly ExpenseState[],
  shiftId: string,
): CashExpenseTotals {
  return cashOut(
    expenses.filter((expense) => expense.shiftId === shiftId && isCashSource(expense.source)),
  );
}

/** EXP1-03: the till-cash expenses of a mart till (a forecourt till's belong to its shift). */
export function tillCashOut(expenses: readonly ExpenseState[], tillId: string): CashExpenseTotals {
  return cashOut(
    expenses.filter(
      (expense) =>
        expense.tillSessionId === tillId &&
        expense.shiftId === null &&
        expense.source === 'till_cash',
    ),
  );
}

export const EMPTY_EXPENSES: ExpenseSnapshot = {
  stationId: null,
  categories: [],
  settings: [],
  tills: [],
  expenses: [],
};

export const EXPENSES_WATCHED = [
  'ps_crud',
  'stations',
  'expense_categories',
  'expense_settings',
  'expenses',
  'expense_decisions',
  'till_sessions',
  'till_closings',
];

/** How many of the station's latest expenses the screen lists. */
const RECENT = 30;

type Row = Record<string, string | number | null>;
const text = (value: string | number | null | undefined) =>
  value === null || value === undefined ? null : String(value);

export async function readExpenses(db: WetStockDb): Promise<ExpenseSnapshot> {
  // The device's own station: it downloads only that one (DEV-08).
  const [here] = await db.getAll<{ id: string }>('SELECT id FROM stations LIMIT 1');
  if (!here) return EMPTY_EXPENSES;
  const stationId = here.id;
  const [categoryRows, settingRows, tillRows, expenseRows, decisionRows] = await Promise.all([
    db.getAll<Row>(
      `SELECT id, name, kind FROM expense_categories
        WHERE archived_at IS NULL ORDER BY kind DESC, name`,
    ),
    db.getAll<Row>(
      `SELECT CAST(auto_approve_limit_kobo AS TEXT) AS limit_kobo, approver_id, effective_from
         FROM expense_settings WHERE station_id = ?`,
      [stationId],
    ),
    db.getAll<Row>(
      `SELECT t.id, t.cashier_id, t.cashier_name, t.shift_id, t.opened_at
         FROM till_sessions t
        WHERE t.station_id = ? AND ifnull(t.status, 'open') <> 'closed'
          AND NOT EXISTS (SELECT 1 FROM till_closings c WHERE c.till_session_id = t.id)
        ORDER BY t.opened_at`,
      [stationId],
    ),
    db.getAll<Row>(
      `SELECT e.id, c.name AS category_name, CAST(e.amount_kobo AS TEXT) AS amount, e.payee, e.source,
              e.spent_on, e.made_at, e.created_by, e.till_session_id,
              COALESCE(e.shift_id,
                (SELECT t.shift_id FROM till_sessions t WHERE t.id = e.till_session_id)) AS shift_id,
              EXISTS (SELECT 1 FROM ps_crud q WHERE q.data LIKE '%' || e.id || '%') AS pending
         FROM expenses e LEFT JOIN expense_categories c ON c.id = e.category_id
        WHERE e.station_id = ? OR e.station_id IS NULL
        ORDER BY e.made_at DESC LIMIT ${RECENT}`,
      [stationId],
    ),
    db.getAll<Row>('SELECT expense_id, step, decision FROM expense_decisions ORDER BY step'),
  ]);
  const decisions = new Map<string, { decision: string }[]>();
  for (const row of decisionRows) {
    const id = String(row.expense_id);
    decisions.set(id, [...(decisions.get(id) ?? []), { decision: String(row.decision) }]);
  }
  return {
    stationId,
    categories: categoryRows.map((row) => ({
      id: String(row.id),
      name: String(row.name ?? ''),
      kind: String(row.kind ?? ''),
    })),
    settings: settingRows.map((row) => ({
      effectiveFrom: syncedTime(String(row.effective_from)),
      autoApproveLimitKobo: BigInt(String(row.limit_kobo ?? '0')),
      approverId: text(row.approver_id),
    })),
    tills: tillRows.map((row) => ({
      id: String(row.id),
      cashierId: text(row.cashier_id),
      cashierName: text(row.cashier_name),
      shiftId: text(row.shift_id),
      openedAt: row.opened_at ? syncedTime(String(row.opened_at)) : null,
    })),
    expenses: expenseRows.map((row) => {
      const made = decisions.get(String(row.id)) ?? [];
      return {
        id: String(row.id),
        categoryName: String(row.category_name ?? ''),
        amountKobo: BigInt(String(row.amount ?? '0')),
        payee: String(row.payee ?? ''),
        source: String(row.source ?? 'shift_cash') as ExpenseSource,
        shiftId: text(row.shift_id),
        tillSessionId: text(row.till_session_id),
        spentOn: String(row.spent_on ?? ''),
        madeAt: String(row.made_at ?? ''),
        createdBy: text(row.created_by),
        status: expenseStatus(made),
        automatic: made.some(
          ({ decision }) => decision === 'auto_approved' || decision === 'self_approved',
        ),
        pending: Boolean(Number(row.pending)),
      };
    }),
  };
}

export function sqliteExpenseStore(db: WetStockDb): ExpenseStore {
  return {
    watch(onChange) {
      let live = true;
      const emit = inOrder(
        () =>
          readExpenses(db).catch((error: unknown) => {
            reportError(error, 'expenses.read');
            return EMPTY_EXPENSES;
          }),
        (snapshot) => {
          if (live) onChange(snapshot);
        },
      );
      emit();
      const abort = new AbortController();
      db.onChangeWithCallback(
        { onChange: emit },
        { tables: EXPENSES_WATCHED, signal: abort.signal },
      );
      return () => {
        live = false;
        abort.abort();
      };
    },
  };
}

/** For tests and previews: keeps the expenses in memory. */
export function memoryExpenseStore(initial: Partial<ExpenseSnapshot> = {}) {
  let snapshot: ExpenseSnapshot = { ...EMPTY_EXPENSES, ...initial };
  const listeners = new Set<(snapshot: ExpenseSnapshot) => void>();
  const store = {
    get snapshot() {
      return snapshot;
    },
    set(next: Partial<ExpenseSnapshot>) {
      snapshot = { ...snapshot, ...next };
      listeners.forEach((listener) => listener(snapshot));
    },
    watch(onChange: (snapshot: ExpenseSnapshot) => void) {
      listeners.add(onChange);
      onChange(snapshot);
      return () => {
        listeners.delete(onChange);
      };
    },
  };
  return store;
}

/** The store's snapshot, kept current; the empty one where there is no store (older tests and previews). */
export function useExpenses(store: ExpenseStore | undefined): ExpenseSnapshot {
  const [snapshot, setSnapshot] = useState<ExpenseSnapshot>(EMPTY_EXPENSES);
  useEffect(() => (store ? store.watch(setSnapshot) : undefined), [store]);
  return snapshot;
}
