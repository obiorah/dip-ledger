// EXP1-01, EXP1-02, EXP1-05 (P1.6): what the Expenses page says, kept apart from the page so it can be tested.
import type {
  ExpenseCategory,
  ExpenseSettingSummary,
  ExpenseSummary,
  ExpenseTotalRow,
} from '@dip-ledger/contracts';
import {
  effectiveGrant,
  formatNaira,
  parseNaira,
  spentDayAfterToday,
  type RoleAssignment,
} from '@dip-ledger/domain';
import type { WebExpenseInput } from './expenses-api';
import type { ChipTone } from '../components/ui';

export const naira = (kobo: string) => `₦${formatNaira(BigInt(kobo))}`;

export type ExpenseStatus = ExpenseSummary['status'];

/** The status chip of an expense: its words and its tone. */
export const STATUS_CHIP: Record<ExpenseStatus, { text: string; tone: ChipTone }> = {
  pending: { text: 'Waiting for approval', tone: 'wait' },
  approved: { text: 'Approved', tone: 'closed' },
  rejected: { text: 'Rejected', tone: 'back' },
  withdrawn: { text: 'Withdrawn', tone: 'plain' },
  reversed: { text: 'Reversed', tone: 'stale' },
};

export const SOURCE_TEXT: Record<ExpenseSummary['source'], string> = {
  shift_cash: 'Shift cash',
  till_cash: 'Till cash',
  bank_transfer: 'Bank transfer',
  card: 'Card',
};

/** "Approved automatically", "Owner self-approved", "Ada Obi: no receipt", or nothing while it waits. */
export function decidedText(expense: ExpenseSummary): string | null {
  if (!expense.decidedBy) return null;
  return expense.reason ? `${expense.decidedBy}: ${expense.reason}` : expense.decidedBy;
}

/** The buttons an expense shows, in order, from what the API says the person may do now. */
export type ExpenseAction = 'approve' | 'reject' | 'withdraw' | 'reverse';
export function actionsOf(expense: ExpenseSummary): ExpenseAction[] {
  const order: ExpenseAction[] = ['approve', 'reject', 'withdraw', 'reverse'];
  return order.filter((action) => expense.may[action]);
}

export const ACTION_LABEL: Record<ExpenseAction, string> = {
  approve: 'Approve',
  reject: 'Reject',
  withdraw: 'Withdraw',
  reverse: 'Reverse',
};

export const DECISION_OF = {
  approve: 'approved',
  reject: 'rejected',
  withdraw: 'withdrawn',
  reverse: 'reversed',
} as const;

/** The toast after a decision. */
export function decidedToast(action: ExpenseAction, expense: ExpenseSummary): string {
  const what = `${expense.categoryName}, ${naira(expense.amountKobo)} to ${expense.payee}`;
  switch (action) {
    case 'approve':
      return `${what}: approved.`;
    case 'reject':
      return `${what}: rejected.`;
    case 'withdraw':
      return `${what}: withdrawn.`;
    case 'reverse':
      return `${what}: reversed. The cash it took off is counted again.`;
  }
}

/** EXP1-05: the name of a totals row, from its station, category or day. */
export function totalName(
  row: ExpenseTotalRow,
  names: { stations: Map<string, string>; categories: Map<string, string> },
  formatDay: (day: string) => string,
): string {
  if (row.categoryId) return names.categories.get(row.categoryId) ?? 'A category no longer listed';
  if (row.stationId) return names.stations.get(row.stationId) ?? 'A station no longer listed';
  if (row.tradingDay) return formatDay(row.tradingDay);
  return 'All';
}

/** EXP1-05: the sum of totals rows, for the foot of each table. */
export function sumOf(rows: readonly ExpenseTotalRow[]): ExpenseTotalRow {
  return rows.reduce<ExpenseTotalRow>(
    (sum, row) => ({
      approvedKobo: (BigInt(sum.approvedKobo) + BigInt(row.approvedKobo)).toString(),
      pendingKobo: (BigInt(sum.pendingKobo) + BigInt(row.pendingKobo)).toString(),
      rejectedKobo: (BigInt(sum.rejectedKobo) + BigInt(row.rejectedKobo)).toString(),
      count: sum.count + row.count,
    }),
    { approvedKobo: '0', pendingKobo: '0', rejectedKobo: '0', count: 0 },
  );
}

/** The day `days` before or after a YYYY-MM-DD day, in the calendar (no time zone involved). */
export function dayPlus(day: string, days: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/** Categories in the order a list shows them: operational first, then by name; archived last. */
export function sortedCategories(categories: readonly ExpenseCategory[]): ExpenseCategory[] {
  return [...categories].sort(
    (a, b) =>
      Number(a.archived) - Number(b.archived) ||
      (a.kind === b.kind ? 0 : a.kind === 'operational' ? -1 : 1) ||
      a.name.localeCompare(b.name),
  );
}

export const KIND_TEXT: Record<ExpenseCategory['kind'], string> = {
  operational: 'Operational',
  administrative: 'Administrative',
};

/** EXP1-02: the limit line of a station. */
export function limitText(setting: ExpenseSettingSummary): string {
  const limit = `Approved by itself up to ${naira(setting.autoApproveLimitKobo)}`;
  const who = setting.approverName
    ? `named approver ${setting.approverName}`
    : 'no named approver, so the owners decide above the limit';
  return `${limit}; ${who}.`;
}

/** EXP1-01 (CTO, 1 Jan 2027): the web form, checked before it is sent. The API checks it again. */
export interface RecordForm {
  stationId: string;
  categoryId: string;
  amount: string;
  payee: string;
  source: 'bank_transfer' | 'card';
  spentOn: string;
  note: string;
}

export function recordInputOf(id: string, form: RecordForm, now: Date): WebExpenseInput {
  if (!form.stationId) throw new Error('Choose the station.');
  if (!form.categoryId) throw new Error('Choose a category.');
  const kobo = parseNaira(form.amount);
  if (kobo === null || kobo <= 0n)
    throw new Error('Type the amount in naira, more than nothing, with at most 2 decimal places.');
  if (!form.payee.trim()) throw new Error('Type who was paid.');
  if (!form.spentOn) throw new Error('Choose the day it was spent.');
  if (spentDayAfterToday(form.spentOn, now))
    throw new Error('The day it was spent cannot be after today.');
  return {
    id,
    station_id: form.stationId,
    category_id: form.categoryId,
    amount_kobo: kobo.toString(),
    payee: form.payee.trim(),
    source: form.source,
    spent_on: form.spentOn,
    note: form.note.trim() || null,
  };
}

/** EXP1-01: the stations where this person requests expenses for the station or the company, not only their own. */
export function recordStations<T extends { id: string }>(
  roles: readonly RoleAssignment[],
  stations: readonly T[],
): T[] {
  return stations.filter((station) => {
    const grant = effectiveGrant(roles, 'expense.request', station.id);
    return grant !== null && grant.scope !== 'own';
  });
}

/** EXP1-02: the form of a station's limit, checked, as the API takes it. */
export function settingInputOf(form: { limit: string; approverId: string }): {
  auto_approve_limit_kobo: string;
  approver_id: string | null;
} {
  const kobo = parseNaira(form.limit);
  if (kobo === null || kobo < 0n)
    throw new Error('Type the limit in naira, with at most 2 decimal places.');
  return { auto_approve_limit_kobo: kobo.toString(), approver_id: form.approverId || null };
}
