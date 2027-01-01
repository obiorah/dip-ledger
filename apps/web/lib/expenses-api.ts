// EXP1-01, EXP1-02, EXP1-05: the back office's calls for expenses. createApi (api.ts) gives them its `json`.
import type {
  ExpenseApproverOption,
  ExpenseCategory,
  ExpenseDecisionInput,
  ExpenseSettingSummary,
  ExpensesPage,
} from '@dip-ledger/contracts';

type Json = <T>(method: string, path: string, body?: unknown) => Promise<T>;

export interface ExpensesAsked {
  from: string;
  to: string;
  stationId?: string;
  status?: string;
}

/** EXP1-01: what the web form sends; the id is made in the browser so a retry is the same expense. */
export interface WebExpenseInput {
  id: string;
  station_id: string;
  category_id: string;
  amount_kobo: string;
  payee: string;
  source: 'bank_transfer' | 'card';
  spent_on: string;
  note: string | null;
}

export function expensesApi(json: Json) {
  return {
    /** EXP1-05: the expenses of a period, with their totals by category, station and day. */
    page: (asked: ExpensesAsked) => {
      const query = new URLSearchParams({ from: asked.from, to: asked.to });
      if (asked.stationId) query.set('stationId', asked.stationId);
      if (asked.status) query.set('status', asked.status);
      return json<ExpensesPage>('GET', `/expenses?${query.toString()}`);
    },
    /** EXP1-01 (CTO, 1 Jan 2027): a bank transfer or card payment typed in the back office. */
    record: (input: WebExpenseInput) => json<void>('POST', '/expenses', input),
    /** EXP1-02, EXP1-03: approve, reject, withdraw or reverse. */
    decide: (expenseId: string, input: ExpenseDecisionInput) =>
      json<void>('POST', `/expenses/${expenseId}/decision`, input),
    categories: () => json<ExpenseCategory[]>('GET', '/expenses/categories'),
    addCategory: (input: { kind: ExpenseCategory['kind']; name: string }) =>
      json<ExpenseCategory>('POST', '/expenses/categories', input),
    changeCategory: (id: string, change: { name?: string; archived?: boolean }) =>
      json<ExpenseCategory>('PATCH', `/expenses/categories/${id}`, change),
    settings: () => json<ExpenseSettingSummary[]>('GET', '/expenses/settings'),
    approvers: (stationId: string) =>
      json<ExpenseApproverOption[]>('GET', `/expenses/settings/${stationId}/approvers`),
    setSetting: (
      stationId: string,
      input: { auto_approve_limit_kobo: string; approver_id: string | null },
    ) => json<ExpenseSettingSummary>('PUT', `/expenses/settings/${stationId}`, input),
  };
}
