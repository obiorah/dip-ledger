import {
  and,
  eq,
  inArray,
  isNull,
  memberships,
  or,
  prices,
  shifts,
  tenants,
  tradingDays,
  users,
  type shiftDecisions,
  type shiftDeclarations,
  type TenantTx,
} from '@dip-ledger/db';
import { effectiveGrant, tradingDayOf } from '@dip-ledger/domain';
import type {
  AfterExpensesItem,
  ShiftDeclarationItem,
  SyncUploadEntry,
} from '@dip-ledger/contracts';
import type { Schema } from '../../common/http.js';
import { SyncRejection, type SyncContext } from '../../sync/sync-handlers.js';

/** A new record from a device, checked against its contract. These records are never changed (hard rule 4). */
export function newRecord<T>(entry: SyncUploadEntry, schema: Schema<T>): T {
  if (entry.op !== 'PUT')
    throw new SyncRejection('INVALID_OPERATION', 'What a shift recorded is never changed.');
  const record = schema.safeParse(entry.data);
  if (!record.success) throw new SyncRejection('INVALID_RECORD', record.error.issues[0]!.message);
  return record.data;
}

/** ROLE-02: attendants close their own shifts, managers any at their station. */
export function closesForOthers(context: Pick<SyncContext, 'assignments' | 'stationId'>): boolean {
  const scope = effectiveGrant(context.assignments, 'shift.close', context.stationId)?.scope;
  return scope === 'station' || scope === 'company';
}

/**
 * BR-SHF-12 (ADR 0007 item 10): who may enter the correction of a reopened shift: whoever may reopen it (the
 * owner), or a manager of its station with the shift-close permission. Never an attendant.
 */
export function mayCorrect(assignments: SyncContext['assignments'], stationId: string): boolean {
  return (
    effectiveGrant(assignments, 'shift.reopen', stationId) !== null ||
    closesForOthers({ assignments, stationId })
  );
}

/** The shift, locked until the transaction ends: closing and deciding happen one at a time. */
export async function lockedShift(tx: TenantTx, shiftId: string, stationId: string) {
  const [shift] = await tx
    .select()
    .from(shifts)
    .where(and(eq(shifts.id, shiftId), eq(shifts.stationId, stationId)))
    .for('update');
  if (!shift) throw new SyncRejection('NOT_FOUND', 'There is no such shift at this station.');
  return shift;
}

/**
 * Every price of these products that can apply at this station, past and future. One cancelled before it
 * started never applied (SET-10).
 */
export function pricesAt(tx: TenantTx, productIds: string[], stationId: string) {
  return tx
    .select()
    .from(prices)
    .where(
      and(
        inArray(prices.productId, productIds),
        isNull(prices.unitId),
        isNull(prices.cancelledAt),
        or(isNull(prices.stationId), eq(prices.stationId, stationId)),
      ),
    );
}

/** BR-NUM-04: the trading day a moment belongs to, by the tenant's day start. */
export async function tradingDayAt(tx: TenantTx, at: Date): Promise<string> {
  const [tenant] = await tx.select({ dayStart: tradingDays }).from(tenants);
  // DEV-04 (CTO, 2 Jan 2027): never later than today's by the server, whatever the phone's clock said.
  const now = new Date();
  return tradingDayOf(at < now ? at : now, tenant!.dayStart);
}

/** The names of people in this business, also deactivated ones. */
export async function namesOf(
  tx: TenantTx,
  userIds: string[],
): Promise<(userId: string) => string | null> {
  if (userIds.length === 0) return () => null;
  const rows = await tx
    .select({ id: users.id, name: users.name })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(inArray(memberships.userId, [...new Set(userIds)]));
  const names = new Map(rows.map((row) => [row.id, row.name]));
  return (userId) => names.get(userId) ?? null;
}

/** SHF-10, SHF-12: a count of the cash with its decision, as the back office shows it. */
export function declarationItem(
  row: {
    declaration: typeof shiftDeclarations.$inferSelect;
    decision: typeof shiftDecisions.$inferSelect | null;
  },
  name: (userId: string) => string | null,
  after?: ReadonlyMap<string, AfterExpensesItem>,
): ShiftDeclarationItem {
  const { declaration, decision } = row;
  return {
    id: declaration.id,
    expectedSalesKobo: declaration.expectedSalesKobo.toString(),
    cardKobo: declaration.cardKobo.toString(),
    transferKobo: declaration.transferKobo.toString(),
    pettyCashKobo: declaration.pettyCashKobo.toString(),
    expectedCashKobo: declaration.expectedCashKobo.toString(),
    declaredCashKobo: declaration.declaredCashKobo.toString(),
    varianceKobo: declaration.varianceKobo.toString(),
    declaredAt: declaration.declaredAt.toISOString(),
    declaredByName: name(declaration.createdBy),
    decision: decision && {
      decision: decision.decision as NonNullable<ShiftDeclarationItem['decision']>['decision'],
      comment: decision.comment,
      decidedAt: decision.decidedAt.toISOString(),
      decidedByName: name(decision.decidedBy),
    },
    // EXP1-03: the count stays as it was; expenses decided since give the figures beside it.
    afterExpenses: after?.get(declaration.id) ?? null,
  };
}
