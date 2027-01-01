import {
  and,
  asc,
  desc,
  eq,
  expenseCashChanges,
  expenseCategories,
  expenseDecisions,
  expenses,
  inArray,
  isNull,
  shiftClosings,
  shiftDecisions,
  shiftDeclarations,
  shifts,
  tenants,
  tillClosings,
  tillDecisions,
  tillSessions,
  type TenantTx,
} from '@dip-ledger/db';
import {
  afterExpenses,
  CASH_SOURCES,
  cashOut,
  automaticTogether,
  expenseStatus,
  selfReversed,
  stricterBand,
  varianceBand,
  type ExpenseStatus,
} from '@dip-ledger/domain';
import type { AfterExpensesItem, SessionExpenses } from '@dip-ledger/contracts';
import type { AuditActor, AuditService } from '../audit/audit.service.js';
import { namesOf } from '../forecourt/shifts/shift-records.js';

// EXP1-03, EXP1-04 (P1.6): what a shift's or till's cash expenses do to its expected cash. Only approved ones
// are taken off; pending ones wait and rejected ones are "unapproved cash out". A shift's are those paid
// from its cash and from its forecourt till; a mart till's those paid from its own cash.

export interface CashExpenseItem {
  id: string;
  categoryName: string;
  amountKobo: bigint;
  payee: string;
  source: string;
  status: ExpenseStatus;
  madeAt: Date;
  createdBy: string;
  /** EXP1-02: approved automatically (at or below the limit) and not reversed since. */
  automatic: boolean;
  limitKobo: bigint;
  /** EXP1-03 (CTO, 1 Jan 2027): approved as it arrived, after the count; when it reached the server. */
  arrivedAfterCountAt: Date | null;
  /** EXP1-03: reversed by its own maker, a sole owner. */
  ownerSelfReversed: boolean;
}

export interface CashExpenses {
  approvedKobo: bigint;
  pendingKobo: bigint;
  rejectedKobo: bigint;
  items: CashExpenseItem[];
}

const NONE: CashExpenses = { approvedKobo: 0n, pendingKobo: 0n, rejectedKobo: 0n, items: [] };

/** EXP1-03: the cash expenses of these shifts, or of these mart tills, by shift or till. */
export async function cashExpensesOf(
  tx: TenantTx,
  of: { shiftIds: readonly string[] } | { tillIds: readonly string[] },
): Promise<Map<string, CashExpenses>> {
  const ids = 'shiftIds' in of ? of.shiftIds : of.tillIds;
  const found = new Map<string, CashExpenses>();
  if (ids.length === 0) return found;
  const rows = await tx
    .select({
      id: expenses.id,
      shiftId: expenses.shiftId,
      tillSessionId: expenses.tillSessionId,
      categoryName: expenseCategories.name,
      amountKobo: expenses.amountKobo,
      payee: expenses.payee,
      source: expenses.source,
      madeAt: expenses.madeAt,
      createdBy: expenses.createdBy,
      limitKobo: expenses.limitKobo,
      receivedAt: expenses.receivedAt,
    })
    .from(expenses)
    .innerJoin(expenseCategories, eq(expenseCategories.id, expenses.categoryId))
    .where(
      and(
        inArray(expenses.source, [...CASH_SOURCES]),
        'shiftIds' in of
          ? inArray(expenses.shiftId, [...ids])
          : and(inArray(expenses.tillSessionId, [...ids]), isNull(expenses.shiftId)),
      ),
    )
    .orderBy(asc(expenses.madeAt), asc(expenses.id));
  const decisions =
    rows.length === 0
      ? []
      : await tx
          .select({
            id: expenseDecisions.id,
            expenseId: expenseDecisions.expenseId,
            decision: expenseDecisions.decision,
            decidedBy: expenseDecisions.decidedBy,
          })
          .from(expenseDecisions)
          .where(
            inArray(
              expenseDecisions.expenseId,
              rows.map(({ id }) => id),
            ),
          )
          .orderBy(asc(expenseDecisions.step));
  // EXP1-03: an approval made as the expense arrived that changed a count's figures arrived after it.
  const changed =
    decisions.length === 0
      ? []
      : await tx
          .select({ decisionId: expenseCashChanges.decisionId })
          .from(expenseCashChanges)
          .where(
            inArray(
              expenseCashChanges.decisionId,
              decisions.map(({ id }) => id),
            ),
          );
  const changedBy = new Set(changed.map(({ decisionId }) => decisionId));
  for (const row of rows) {
    const key = 'shiftIds' in of ? row.shiftId! : row.tillSessionId!;
    const own = decisions.filter(({ expenseId }) => expenseId === row.id);
    const status = expenseStatus(own);
    const first = own.find(({ decision }) => decision !== 'reversed');
    const asMade = first?.decision === 'auto_approved' || first?.decision === 'self_approved';
    const item: CashExpenseItem = {
      id: row.id,
      categoryName: row.categoryName,
      amountKobo: row.amountKobo,
      payee: row.payee,
      source: row.source,
      status,
      madeAt: row.madeAt,
      createdBy: row.createdBy,
      automatic: status === 'approved' && first?.decision === 'auto_approved',
      limitKobo: row.limitKobo,
      arrivedAfterCountAt: asMade && changedBy.has(first.id) ? row.receivedAt : null,
      ownerSelfReversed: own.some((each) => selfReversed(each, row.createdBy)),
    };
    const items = [...(found.get(key)?.items ?? []), item];
    found.set(key, { ...cashOut(items), items });
  }
  return found;
}

export async function shiftCashExpenses(tx: TenantTx, shiftId: string): Promise<CashExpenses> {
  return (await cashExpensesOf(tx, { shiftIds: [shiftId] })).get(shiftId) ?? NONE;
}

export async function tillCashExpenses(tx: TenantTx, tillId: string): Promise<CashExpenses> {
  return (await cashExpensesOf(tx, { tillIds: [tillId] })).get(tillId) ?? NONE;
}

/** EXP1-03, EXP1-04: as a report shows them. Withdrawn and reversed ones are listed too. */
export async function sessionExpensesItem(
  tx: TenantTx,
  found: CashExpenses | undefined,
): Promise<SessionExpenses> {
  const { approvedKobo, pendingKobo, rejectedKobo, items } = found ?? NONE;
  const name = await namesOf(
    tx,
    items.map(({ createdBy }) => createdBy),
  );
  const together = automaticTogether(items);
  return {
    approvedKobo: approvedKobo.toString(),
    pendingKobo: pendingKobo.toString(),
    rejectedKobo: rejectedKobo.toString(),
    automaticTogether: together
      ? { count: together.count, totalKobo: together.totalKobo.toString() }
      : null,
    items: items.map((item) => ({
      id: item.id,
      categoryName: item.categoryName,
      amountKobo: item.amountKobo.toString(),
      payee: item.payee,
      status: item.status,
      madeAt: item.madeAt.toISOString(),
      madeByName: name(item.createdBy),
      arrivedAfterCountAt: item.arrivedAfterCountAt?.toISOString() ?? null,
      ownerSelfReversed: item.ownerSelfReversed,
    })),
  };
}

/** EXP1-03: the figures after expenses decided since each of these counts, by the count's id. */
export async function afterExpensesOf(
  tx: TenantTx,
  of: { declarationIds: readonly string[] } | { tillClosingIds: readonly string[] },
): Promise<Map<string, AfterExpensesItem>> {
  const ids = 'declarationIds' in of ? of.declarationIds : of.tillClosingIds;
  const found = new Map<string, AfterExpensesItem>();
  if (ids.length === 0) return found;
  const column =
    'declarationIds' in of ? expenseCashChanges.declarationId : expenseCashChanges.tillClosingId;
  const rows = await tx
    .select()
    .from(expenseCashChanges)
    .where(inArray(column, [...ids]))
    .orderBy(asc(expenseCashChanges.createdAt), asc(expenseCashChanges.id));
  for (const row of rows)
    found.set(('declarationIds' in of ? row.declarationId : row.tillClosingId)!, {
      expectedCashKobo: row.expectedCashKobo.toString(),
      varianceKobo: row.varianceKobo.toString(),
      band: row.band,
      at: row.createdAt.toISOString(),
    });
  return found;
}

/** The band a waiting count now needs: the latest change's, else the count's own. */
export async function bandNow(
  tx: TenantTx,
  count: { declarationId: string } | { tillClosingId: string },
  band: string,
): Promise<string> {
  const [last] = await tx
    .select({ band: expenseCashChanges.band })
    .from(expenseCashChanges)
    .where(
      'declarationId' in count
        ? eq(expenseCashChanges.declarationId, count.declarationId)
        : eq(expenseCashChanges.tillClosingId, count.tillClosingId),
    )
    .orderBy(desc(expenseCashChanges.createdAt), desc(expenseCashChanges.id))
    .limit(1);
  return last?.band ?? band;
}

interface Changed {
  expenseId: string;
  decisionId: string;
  stationId: string;
  shiftId: string | null;
  tillSessionId: string | null;
  source: string;
  at: Date;
  /**
   * EXP1-03 (CTO, 1 Jan 2027): approved as it arrived (automatically, or an owner's self-approval), not by a
   * person deciding it. Then a waiting shift or till keeps the band it had and keeps waiting.
   */
  asArrived?: boolean;
}

/** EXP1-03: a shift or till that had closed or been decided before an expense changed its figures. */
export interface ChangedAfterClose {
  entityType: 'shift' | 'till_session';
  entityId: string;
}

/**
 * EXP1-03 (CTO, 28 Dec 2026): an expense approved or reversed after its shift's or till's cash was counted.
 * The count is never edited; an expense_cash_changes row says which expense changed the expected cash and
 * what the difference is after it, audited in the same transaction. A shift or till still waiting for its
 * difference to be accepted takes its band from the new difference, so within the first limit it closes;
 * one already closed stays closed. One sent back for a recount waits for the recount, which counts again
 * with the expenses approved by then. Nothing happens while the shift or till is open.
 *
 * CTO, 1 Jan 2027: an expense approved as it arrived after the count (asArrived) never closes it, so a
 * phone's clock set back cannot close a shortage with nobody looking. A waiting shift or till keeps the
 * stricter of its band and the new one until a person decides; one already closed or decided is returned,
 * so the station's managers and the owners are told.
 */
export async function expenseCashChanged(
  tx: TenantTx,
  audit: AuditService,
  actor: AuditActor,
  changed: Changed,
): Promise<ChangedAfterClose | null> {
  if (!(CASH_SOURCES as readonly string[]).includes(changed.source)) return null;
  if (changed.shiftId)
    return shiftChanged(tx, audit, actor, { ...changed, shiftId: changed.shiftId });
  if (changed.tillSessionId)
    return tillChanged(tx, audit, actor, { ...changed, tillSessionId: changed.tillSessionId });
  return null;
}

async function shiftChanged(
  tx: TenantTx,
  audit: AuditService,
  actor: AuditActor,
  changed: Changed & { shiftId: string },
): Promise<ChangedAfterClose | null> {
  const [shift] = await tx
    .select({ status: shifts.status })
    .from(shifts)
    .where(eq(shifts.id, changed.shiftId))
    .for('update');
  if (!shift || shift.status === 'open') return null;
  const [last] = await tx
    .select({ declaration: shiftDeclarations, decision: shiftDecisions.decision })
    .from(shiftDeclarations)
    .innerJoin(shiftClosings, eq(shiftClosings.id, shiftDeclarations.closingId))
    .leftJoin(shiftDecisions, eq(shiftDecisions.declarationId, shiftDeclarations.id))
    .where(eq(shiftDeclarations.shiftId, changed.shiftId))
    .orderBy(desc(shiftClosings.version), desc(shiftDeclarations.attempt))
    .limit(1);
  if (!last) return null;
  const { declaration } = last;
  const [limits] = await tx
    .select({ tier1Kobo: tenants.varianceTier1Kobo, tier2Kobo: tenants.varianceTier2Kobo })
    .from(tenants);
  const now = await shiftCashExpenses(tx, changed.shiftId);
  const before = await afterExpensesOf(tx, { declarationIds: [declaration.id] });
  const outcome = await recordChange(tx, {
    changed,
    count: declaration,
    pettyCashNowKobo: now.approvedKobo,
    priorExpectedKobo: BigInt(
      before.get(declaration.id)?.expectedCashKobo ?? declaration.expectedCashKobo,
    ),
    limits: limits!,
    where: { shiftId: changed.shiftId, declarationId: declaration.id },
    bandBefore: changed.asArrived
      ? await bandNow(tx, { declarationId: declaration.id }, declaration.band)
      : null,
  });
  if (!outcome) return null;
  // The shift's band now decides; within the first limit a shift still waiting closes (BR-SHF-08), unless
  // the expense was approved as it arrived (CTO, 1 Jan 2027).
  const waiting = shift.status === 'pending_approval' && last.decision === null;
  const status =
    waiting && outcome.band === 'automatic' && !changed.asArrived ? 'closed' : shift.status;
  if (status !== shift.status)
    await tx.update(shifts).set({ status }).where(eq(shifts.id, changed.shiftId));
  await audit.record(tx, actor, {
    action: 'expense.cash_change',
    entityType: 'shift',
    entityId: changed.shiftId,
    stationId: changed.stationId,
    before: { status: shift.status, expectedCashKobo: outcome.priorExpectedKobo.toString() },
    after: { status, ...outcome.after },
    ...(actor.deviceId ? { deviceAt: changed.at } : {}),
  });
  return changed.asArrived && (shift.status === 'closed' || last.decision !== null)
    ? { entityType: 'shift', entityId: changed.shiftId }
    : null;
}

async function tillChanged(
  tx: TenantTx,
  audit: AuditService,
  actor: AuditActor,
  changed: Changed & { tillSessionId: string },
): Promise<ChangedAfterClose | null> {
  const [till] = await tx
    .select({ status: tillSessions.status })
    .from(tillSessions)
    .where(eq(tillSessions.id, changed.tillSessionId))
    .for('update');
  if (!till || till.status === 'open') return null;
  const [last] = await tx
    .select({ count: tillClosings, decision: tillDecisions.decision })
    .from(tillClosings)
    .leftJoin(tillDecisions, eq(tillDecisions.closingId, tillClosings.id))
    .where(eq(tillClosings.tillSessionId, changed.tillSessionId))
    .orderBy(desc(tillClosings.attempt))
    .limit(1);
  if (!last) return null;
  const { count } = last;
  const [limits] = await tx
    .select({
      tier1Kobo: tenants.tillVarianceTier1Kobo,
      tier2Kobo: tenants.tillVarianceTier2Kobo,
    })
    .from(tenants);
  const now = await tillCashExpenses(tx, changed.tillSessionId);
  const before = await afterExpensesOf(tx, { tillClosingIds: [count.id] });
  const outcome = await recordChange(tx, {
    changed,
    count,
    pettyCashNowKobo: now.approvedKobo,
    priorExpectedKobo: BigInt(before.get(count.id)?.expectedCashKobo ?? count.expectedCashKobo),
    limits: limits!,
    where: { tillSessionId: changed.tillSessionId, tillClosingId: count.id },
    bandBefore: changed.asArrived
      ? await bandNow(tx, { tillClosingId: count.id }, count.band)
      : null,
  });
  if (!outcome) return null;
  const waiting = till.status === 'pending_approval' && last.decision === null;
  const status =
    waiting && outcome.band === 'automatic' && !changed.asArrived ? 'closed' : till.status;
  if (status !== till.status)
    await tx.update(tillSessions).set({ status }).where(eq(tillSessions.id, changed.tillSessionId));
  await audit.record(tx, actor, {
    action: 'expense.cash_change',
    entityType: 'till_session',
    entityId: changed.tillSessionId,
    stationId: changed.stationId,
    before: { status: till.status, expectedCashKobo: outcome.priorExpectedKobo.toString() },
    after: { status, ...outcome.after },
    ...(actor.deviceId ? { deviceAt: changed.at } : {}),
  });
  return changed.asArrived && (till.status === 'closed' || last.decision !== null)
    ? { entityType: 'till_session', entityId: changed.tillSessionId }
    : null;
}

async function recordChange(
  tx: TenantTx,
  made: {
    changed: Changed;
    count: {
      tenantId: string;
      declaredCashKobo: bigint;
      expectedCashKobo: bigint;
      pettyCashKobo: bigint;
    };
    pettyCashNowKobo: bigint;
    priorExpectedKobo: bigint;
    limits: { tier1Kobo: bigint; tier2Kobo: bigint };
    where:
      { shiftId: string; declarationId: string } | { tillSessionId: string; tillClosingId: string };
    /** EXP1-03: for an expense approved as it arrived, the band before it, which it never lowers. */
    bandBefore: string | null;
  },
) {
  const { changed, count } = made;
  const figures = afterExpenses({
    declaredCashKobo: count.declaredCashKobo,
    expectedCashKobo: count.expectedCashKobo,
    pettyCashKobo: count.pettyCashKobo,
    pettyCashNowKobo: made.pettyCashNowKobo,
  });
  const changeKobo = figures.expectedCashKobo - made.priorExpectedKobo;
  // The count already took this expense off (it arrived before the count), or nothing moved.
  if (changeKobo === 0n) return null;
  const bandNew = varianceBand(figures.varianceKobo, made.limits);
  const band = made.bandBefore === null ? bandNew : stricterBand(made.bandBefore, bandNew);
  const [row] = await tx
    .insert(expenseCashChanges)
    .values({
      tenantId: count.tenantId,
      stationId: changed.stationId,
      expenseId: changed.expenseId,
      decisionId: changed.decisionId,
      ...made.where,
      changeKobo,
      expectedCashKobo: figures.expectedCashKobo,
      varianceKobo: figures.varianceKobo,
      band,
    })
    .returning({ id: expenseCashChanges.id });
  return {
    band,
    priorExpectedKobo: made.priorExpectedKobo,
    after: {
      changeId: row!.id,
      expenseId: changed.expenseId,
      decisionId: changed.decisionId,
      changeKobo: changeKobo.toString(),
      expectedCashKobo: figures.expectedCashKobo.toString(),
      varianceKobo: figures.varianceKobo.toString(),
      band,
    },
  };
}
