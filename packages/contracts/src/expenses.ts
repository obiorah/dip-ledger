import { z } from 'zod';

// EXP1-01 to EXP1-06: what a device uploads for an expense and a decision on one, and what the web sends.
// Field names are the synced columns'. Amounts are strings of digits in kobo. When each was made is the
// upload entry's createdAt, and who by its createdBy.

export const EXPENSE_SOURCE_VALUES = ['shift_cash', 'till_cash', 'bank_transfer', 'card'] as const;
export const EXPENSE_KIND_VALUES = ['operational', 'administrative'] as const;
/** The decisions a person makes; 'auto_approved' and 'self_approved' are the server's own. */
export const EXPENSE_DECISION_INPUT_VALUES = [
  'approved',
  'rejected',
  'withdrawn',
  'reversed',
] as const;
export const EXPENSE_STATUS_VALUES = [
  'pending',
  'approved',
  'rejected',
  'withdrawn',
  'reversed',
] as const;

const id = z.guid('An id is missing');
const positive = z
  .string()
  .regex(/^\d{1,15}$/, 'Type the amount in whole naira and kobo')
  .transform((text) => BigInt(text))
  .refine((value) => value > 0n, 'The amount must be more than zero');
/** Kobo, zero allowed. */
const amount = z
  .string()
  .regex(/^\d{1,15}$/, 'Use an amount of zero or more')
  .transform((text) => BigInt(text));
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((text) => text || null);
// PowerSync leaves empty columns out of an upload.
const optionalId = z
  .union([id, z.literal('')])
  .nullish()
  .transform((value) => value || null);

const expenseFields = {
  category_id: id,
  amount_kobo: positive,
  payee: z.string().trim().min(1, 'Type who was paid').max(100),
  source: z.enum(EXPENSE_SOURCE_VALUES, 'Choose where the money came from'),
  shift_id: optionalId,
  till_session_id: optionalId,
  spent_on: z.iso.date('Choose the day it was spent'),
  note: optionalText(300),
};

/** EXP1-01: shift cash names its shift, and till cash its till. */
const sourceHasSession = (expense: {
  source: (typeof EXPENSE_SOURCE_VALUES)[number];
  shift_id: string | null;
  till_session_id: string | null;
}) =>
  (expense.source !== 'shift_cash' || expense.shift_id !== null) &&
  (expense.source !== 'till_cash' || expense.till_session_id !== null);
const SOURCE_NEEDS_SESSION = {
  message: 'Cash from a shift or a till needs that shift or till open',
  path: ['source'],
};

/** EXP1-01: a row of `expenses` from a device. Its station is the device's. */
export const expenseUpload = z.object(expenseFields).refine(sourceHasSession, SOURCE_NEEDS_SESSION);
export type ExpenseUpload = z.infer<typeof expenseUpload>;

/**
 * EXP1-01 (CTO, 1 Jan 2027): the sources the web form offers. Cash from a shift or a till is recorded on the
 * station's phone, where the shift or till is.
 */
export const WEB_EXPENSE_SOURCES = ['bank_transfer', 'card'] as const;

/** EXP1-01: an expense typed on the web, for a station the person may use. `id` makes a retry the same one. */
export const expenseInput = z.object({
  id,
  station_id: id,
  category_id: expenseFields.category_id,
  amount_kobo: expenseFields.amount_kobo,
  payee: expenseFields.payee,
  source: z.enum(WEB_EXPENSE_SOURCES, 'Choose bank transfer or card'),
  spent_on: expenseFields.spent_on,
  note: expenseFields.note,
});
export type ExpenseInput = z.input<typeof expenseInput>;

/**
 * EXP1-02, BR-APR-04: a decision on an expense. Reversing an approved one needs a reason.
 * TODO(PRD-GAP): withdrawing before a decision and reversing after approval are the CTO's defaults.
 */
const decisionFields = {
  decision: z.enum(EXPENSE_DECISION_INPUT_VALUES, 'Choose a decision'),
  reason: optionalText(300),
};
const reversalHasReason = (decision: { decision: string; reason: string | null }) =>
  decision.decision !== 'reversed' || decision.reason !== null;
const REVERSAL_NEEDS_REASON = { message: 'Type why it is reversed', path: ['reason'] };

export const expenseDecisionInput = z
  .object(decisionFields)
  .refine(reversalHasReason, REVERSAL_NEEDS_REASON);
export type ExpenseDecisionInput = z.input<typeof expenseDecisionInput>;

/** A row of `expense_decisions` from a device. */
export const expenseDecisionUpload = z
  .object({ expense_id: id, ...decisionFields })
  .refine(reversalHasReason, REVERSAL_NEEDS_REASON);

/** EXP1-01: the owner adds, renames and archives categories. */
export const expenseCategoryInput = z.object({
  kind: z.enum(EXPENSE_KIND_VALUES, 'Choose operational or administrative'),
  name: z.string().trim().min(1, 'Type a name').max(60),
});
export const expenseCategoryChange = z
  .object({
    name: z.string().trim().min(1, 'Type a name').max(60).optional(),
    archived: z.boolean().optional(),
  })
  .refine((change) => change.name !== undefined || change.archived !== undefined, {
    message: 'Nothing to change',
  });

/**
 * EXP1-02: a station's auto-approve limit and its single named approver, from now on.
 * TODO(PRD-GAP): one named approver per station, who holds expense.approve there.
 */
export const expenseSettingInput = z.object({
  auto_approve_limit_kobo: amount,
  approver_id: optionalId,
});

/** EXP1-05: the Expenses page's filter, and the totals by category, station and day. */
export const expensesQuery = z.object({
  stationId: id.optional(),
  from: z.iso.date('Use a date'),
  to: z.iso.date('Use a date'),
  status: z.enum(EXPENSE_STATUS_VALUES).optional(),
});

export interface ExpenseCategory {
  id: string;
  kind: (typeof EXPENSE_KIND_VALUES)[number];
  name: string;
  presetKey: string | null;
  archived: boolean;
}

export interface ExpenseSummary {
  id: string;
  stationId: string;
  stationName: string;
  categoryId: string;
  categoryName: string;
  amountKobo: string;
  payee: string;
  source: (typeof EXPENSE_SOURCE_VALUES)[number];
  shiftId: string | null;
  tillSessionId: string | null;
  spentOn: string;
  tradingDay: string;
  note: string | null;
  madeAt: string;
  madeBy: string;
  status: (typeof EXPENSE_STATUS_VALUES)[number];
  /** "Approved automatically", "Owner self-approved", or who decided and why. */
  decidedBy: string | null;
  decidedAt: string | null;
  reason: string | null;
  hasReceipt: boolean;
  /** What the person asking may do with it now. */
  may: { approve: boolean; reject: boolean; withdraw: boolean; reverse: boolean };
}

export interface ExpenseTotalRow {
  stationId?: string;
  categoryId?: string;
  tradingDay?: string;
  approvedKobo: string;
  pendingKobo: string;
  rejectedKobo: string;
  count: number;
}

export interface ExpensesPage {
  expenses: ExpenseSummary[];
  byCategory: ExpenseTotalRow[];
  byStation: ExpenseTotalRow[];
  byDay: ExpenseTotalRow[];
}

export interface ExpenseSettingSummary {
  stationId: string;
  autoApproveLimitKobo: string;
  approverId: string | null;
  approverName: string | null;
  /** null while the station has the default limit. */
  effectiveFrom: string | null;
}

/** EXP1-02: who may be a station's named approver: those who hold expense.approve there. */
export interface ExpenseApproverOption {
  id: string;
  name: string;
}

/** Kobo as a string of digits, below zero allowed, as the API sends it. */
const figure = z.string().regex(/^-?\d{1,18}$/, 'Not a whole number');

/**
 * EXP1-03, EXP1-04: the cash expenses of one shift or till, as its report shows them. Only approved ones are
 * in the figures; pending ones wait, and rejected ones are "unapproved cash out".
 */
export const sessionExpenses = z.object({
  approvedKobo: figure,
  pendingKobo: figure,
  rejectedKobo: figure,
  /**
   * EXP1-02 (CTO, 1 Jan 2027): how many were approved automatically and their total, when that is above the
   * station's limit; else null.
   */
  automaticTogether: z.object({ count: z.number().int(), totalKobo: figure }).nullable().optional(),
  items: z.array(
    z.object({
      id: z.string(),
      categoryName: z.string(),
      amountKobo: figure,
      payee: z.string(),
      status: z.enum(EXPENSE_STATUS_VALUES),
      madeAt: z.string(),
      madeByName: z.string().nullable(),
      /** EXP1-03 (CTO, 1 Jan 2027): approved as it reached the server after the count; when it arrived. */
      arrivedAfterCountAt: z.string().nullable().optional(),
      /** EXP1-03: reversed by its maker, a sole owner. */
      ownerSelfReversed: z.boolean().optional(),
    }),
  ),
});
export type SessionExpenses = z.infer<typeof sessionExpenses>;

/**
 * EXP1-03 (CTO, 28 Dec 2026): a count's figures after an expense was approved or reversed later. The count
 * itself stays as it was.
 */
export const afterExpensesItem = z.object({
  expectedCashKobo: figure,
  varianceKobo: figure,
  /** automatic, manager or owner: the band the difference then needs. */
  band: z.string(),
  at: z.string(),
});
export type AfterExpensesItem = z.infer<typeof afterExpensesItem>;
