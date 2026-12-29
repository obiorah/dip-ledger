// EXP1-01 to EXP1-06 (P1.6): petty-cash and other expenses of a station, how they are approved, and what they do
// to the cash a shift or till is expected to hold (BR-SHF-06, BR-MRT-04).

/** EXP1-01: where the money came from. */
export const EXPENSE_SOURCES = ['shift_cash', 'till_cash', 'bank_transfer', 'card'] as const;
export type ExpenseSource = (typeof EXPENSE_SOURCES)[number];

/** EXP1-03: only these lower the cash a shift or till is expected to hold. */
export const CASH_SOURCES: readonly ExpenseSource[] = ['shift_cash', 'till_cash'];

export function isCashSource(source: string): boolean {
  return (CASH_SOURCES as readonly string[]).includes(source);
}

/** EXP1-01: the two groups of categories. */
export const EXPENSE_KINDS = ['operational', 'administrative'] as const;
export type ExpenseKind = (typeof EXPENSE_KINDS)[number];

/**
 * EXP1-01: the categories every business starts with; the owner adds, renames and archives them.
 * TODO(PRD-GAP): the PRD names "preset operational and administrative categories from the spec" without
 * listing them. CTO default (28 Dec 2026): this list.
 */
export const PRESET_EXPENSE_CATEGORIES: readonly {
  key: string;
  kind: ExpenseKind;
  name: string;
}[] = [
  { key: 'generator_diesel', kind: 'operational', name: 'Generator diesel' },
  { key: 'repairs', kind: 'operational', name: 'Repairs and maintenance' },
  { key: 'cleaning', kind: 'operational', name: 'Cleaning' },
  { key: 'security', kind: 'operational', name: 'Security' },
  { key: 'transport', kind: 'operational', name: 'Transport' },
  { key: 'utilities', kind: 'operational', name: 'Utilities' },
  { key: 'staff_welfare', kind: 'operational', name: 'Staff welfare' },
  { key: 'levies', kind: 'operational', name: 'Levies and permits' },
  { key: 'other_operational', kind: 'operational', name: 'Other operational' },
  { key: 'office_supplies', kind: 'administrative', name: 'Office supplies' },
  { key: 'bank_charges', kind: 'administrative', name: 'Bank charges' },
  { key: 'professional_fees', kind: 'administrative', name: 'Professional fees' },
  { key: 'other_administrative', kind: 'administrative', name: 'Other administrative' },
];

/** EXP1-02: a station's auto-approve limit until the owner sets one: ₦20,000. */
export const DEFAULT_AUTO_APPROVE_LIMIT_KOBO = 2_000_000n;

/** EXP1-06: a receipt photo is kept only under 300 KB, on the device and on the server. */
export const RECEIPT_MAX_BYTES = 299_999;

/** EXP1-06: the receipt is taken smaller than other photos, so that it fits. */
export const RECEIPT_LONGEST_SIDE = 1200;
export const RECEIPT_QUALITY = 0.35;

export function receiptFits(sizeBytes: number): boolean {
  return Number.isInteger(sizeBytes) && sizeBytes > 0 && sizeBytes <= RECEIPT_MAX_BYTES;
}

/**
 * EXP1-02, BR-APR-04 and the CTO's corrections default: what was decided about an expense, in order. Step 1
 * is the decision (or the maker's withdrawal); step 2 can only reverse an approval.
 */
export const EXPENSE_DECISIONS = [
  'auto_approved',
  'approved',
  'self_approved',
  'rejected',
  'withdrawn',
  'reversed',
] as const;
export type ExpenseDecision = (typeof EXPENSE_DECISIONS)[number];

export type ExpenseStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn' | 'reversed';

const APPROVALS: readonly string[] = ['auto_approved', 'approved', 'self_approved'];

/** What an expense's decisions come to. */
export function expenseStatus(decisions: readonly { decision: string }[]): ExpenseStatus {
  if (decisions.some(({ decision }) => decision === 'reversed')) return 'reversed';
  const first = decisions.find(({ decision }) => decision !== 'reversed');
  if (!first) return 'pending';
  if (APPROVALS.includes(first.decision)) return 'approved';
  return first.decision === 'rejected' ? 'rejected' : 'withdrawn';
}

/** EXP1-02: at or below the limit it is approved as it is made. */
export function approvedAutomatically(amountKobo: bigint, limitKobo: bigint): boolean {
  return amountKobo <= limitKobo;
}

/** A station's expense settings from a moment on: its limit and its named approver. */
export interface ExpenseSetting {
  effectiveFrom: Date;
  autoApproveLimitKobo: bigint;
  approverId: string | null;
}

/**
 * EXP1-02 (CTO, 28 Dec 2026): the settings in force at a moment, so an expense is judged by the limit when it
 * was made, however late it arrives. Before any was set, the default limit and no named approver.
 */
export function settingInForce(settings: readonly ExpenseSetting[], at: Date): ExpenseSetting {
  let found: ExpenseSetting | null = null;
  for (const setting of settings)
    if (
      setting.effectiveFrom.getTime() <= at.getTime() &&
      (!found || setting.effectiveFrom.getTime() >= found.effectiveFrom.getTime())
    )
      found = setting;
  return (
    found ?? {
      effectiveFrom: new Date(0),
      autoApproveLimitKobo: DEFAULT_AUTO_APPROVE_LIMIT_KOBO,
      approverId: null,
    }
  );
}

/**
 * EXP1-02, BR-APR-04: what happens to an expense as it is made. Above the limit it waits for the named
 * approver or an owner; nobody approves their own, so only a sole owner's own (with no one else named) is
 * "owner self-approved".
 */
export function firstDecision(made: {
  amountKobo: bigint;
  limitKobo: bigint;
  /** The maker is an owner. */
  byOwner: boolean;
  /** Someone other than the maker may approve it above the limit: another owner, or a named approver. */
  someoneElse: boolean;
}): 'auto_approved' | 'self_approved' | null {
  if (approvedAutomatically(made.amountKobo, made.limitKobo)) return 'auto_approved';
  if (made.byOwner && !made.someoneElse) return 'self_approved';
  return null;
}

/**
 * EXP1-02, ROLE-03 and the CTO's defaults: why this person may not approve an expense, or null. Owners and the
 * station's named approver approve any amount; others who hold expense.approve only up to the station's
 * limit now. TODO(PRD-GAP): managers and accountants approve nothing above the limit unless named.
 */
export function mayNotApprove(about: {
  approverId: string;
  createdBy: string;
  amountKobo: bigint;
  isOwner: boolean;
  namedApproverId: string | null;
  limitNowKobo: bigint;
}): 'own' | 'above_limit' | null {
  if (about.approverId === about.createdBy) return 'own';
  if (about.isOwner || about.approverId === about.namedApproverId) return null;
  return about.amountKobo <= about.limitNowKobo ? null : 'above_limit';
}

export interface CashExpense {
  source: string;
  amountKobo: bigint;
  status: ExpenseStatus;
}

/**
 * EXP1-03, EXP1-04: a shift's or till's cash expenses. Only approved ones lower the expected cash; pending
 * ones are listed and wait; rejected ones are the "unapproved cash out".
 */
export function cashOut(expenses: readonly CashExpense[]): {
  approvedKobo: bigint;
  pendingKobo: bigint;
  rejectedKobo: bigint;
} {
  const total = (status: ExpenseStatus) =>
    expenses
      .filter((each) => isCashSource(each.source) && each.status === status)
      .reduce((sum, each) => sum + each.amountKobo, 0n);
  return {
    approvedKobo: total('approved'),
    pendingKobo: total('pending'),
    rejectedKobo: total('rejected'),
  };
}

/**
 * EXP1-03 (CTO, 28 Dec 2026): an expense approved or reversed after the count. The count stays as it was;
 * the expected cash and the difference "after expenses" use the approved expenses now in place of those at
 * the count.
 */
export function afterExpenses(count: {
  declaredCashKobo: bigint;
  expectedCashKobo: bigint;
  /** The approved cash expenses the count's expected cash took off. */
  pettyCashKobo: bigint;
  /** The approved cash expenses now. */
  pettyCashNowKobo: bigint;
}): { expectedCashKobo: bigint; varianceKobo: bigint; changed: boolean } {
  const expectedCashKobo = count.expectedCashKobo + count.pettyCashKobo - count.pettyCashNowKobo;
  return {
    expectedCashKobo,
    varianceKobo: count.declaredCashKobo - expectedCashKobo,
    changed: count.pettyCashNowKobo !== count.pettyCashKobo,
  };
}

export interface ExpenseRow {
  stationId: string;
  categoryId: string;
  tradingDay: string;
  amountKobo: bigint;
}

export type ExpenseGrouping = 'station' | 'category' | 'day';

export interface ExpenseTotal {
  stationId: string | null;
  categoryId: string | null;
  tradingDay: string | null;
  amountKobo: bigint;
  count: number;
}

/**
 * EXP1-05: approved expenses added up by station, category and day, in any mix of the three. The daily
 * sales report, the Expenses page and the station P&L (P1.7) all use this.
 */
export function expenseTotals(
  rows: readonly ExpenseRow[],
  by: readonly ExpenseGrouping[],
): ExpenseTotal[] {
  const groups = new Map<string, ExpenseTotal>();
  for (const row of rows) {
    const total: ExpenseTotal = {
      stationId: by.includes('station') ? row.stationId : null,
      categoryId: by.includes('category') ? row.categoryId : null,
      tradingDay: by.includes('day') ? row.tradingDay : null,
      amountKobo: 0n,
      count: 0,
    };
    const key = `${total.stationId}|${total.categoryId}|${total.tradingDay}`;
    const group = groups.get(key) ?? total;
    group.amountKobo += row.amountKobo;
    group.count += 1;
    groups.set(key, group);
  }
  return [...groups.values()].sort(
    (a, b) =>
      (a.tradingDay ?? '').localeCompare(b.tradingDay ?? '') ||
      (a.stationId ?? '').localeCompare(b.stationId ?? '') ||
      (b.amountKobo > a.amountKobo ? 1 : b.amountKobo < a.amountKobo ? -1 : 0) ||
      (a.categoryId ?? '').localeCompare(b.categoryId ?? ''),
  );
}
