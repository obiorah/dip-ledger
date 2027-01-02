import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  and,
  desc,
  eq,
  isNull,
  martReturns,
  martSalePayments,
  martSales,
  martSaleVoids,
  sql,
  tenants,
  tillClosings,
  tillDecisions,
  tillSessions,
  type TenantTx,
} from '@dip-ledger/db';
import {
  countedCashKobo,
  effectiveGrant,
  isSelfApproval,
  tillVariance,
  type RoleAssignment,
} from '@dip-ledger/domain';
import { tillClosingUpload, tillDecisionUpload } from '@dip-ledger/contracts';
import { bandNow, tillCashExpenses } from '../expenses/expense-cash.js';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { namesOf, newRecord } from '../forecourt/shifts/shift-records.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { tillCounted, tillDecided } from './till-alerts.js';
import {
  auditActorFor,
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
} from '../sync/sync-handlers.js';
import { managesHere } from './till-records.js';
import { TillTerminalsService } from './till-terminals.js';

type Closing = (typeof tillClosingUpload)['_output'];
type Decision = (typeof tillDecisionUpload)['_output'];
type Till = typeof tillSessions.$inferSelect;
type Count = typeof tillClosings.$inferSelect;

/**
 * POS-11: "the same approval bands as fuel shifts", so the same people decide a till's difference. The
 * matrix has no till permission of its own for it.
 * TODO(PRD-GAP): the permission matrix names no till variance approval; the shift variance permissions
 * (tier 1 a station manager, tier 2 an owner) decide a till's too.
 */
const TIER1 = 'shift.variance.approve.tier1';
const TIER2 = 'shift.variance.approve.tier2';

interface Approver {
  userId: string;
  assignments: RoleAssignment[];
}

/** POS-11, BR-MRT-04: a till's cash count at its close, and a manager accepting its difference. */
@Injectable()
export class TillCloseService implements OnModuleInit {
  constructor(
    private readonly audit: AuditService,
    private readonly handlers: SyncHandlerRegistry,
    private readonly notifications: NotificationsService,
    private readonly terminals: TillTerminalsService,
  ) {}

  onModuleInit(): void {
    this.handlers.register('till_closings', {
      permission: 'till.close',
      entitlement: 'mart.pos',
      apply: (tx, entry, context) =>
        this.close(tx, entry.id, newRecord(entry, tillClosingUpload), context),
    });
    this.handlers.register('till_decisions', {
      permission: TIER1,
      entitlement: 'mart.pos',
      apply: (tx, entry, context) =>
        this.decide(tx, entry.id, newRecord(entry, tillDecisionUpload), context, {
          stationId: context.stationId,
          deviceId: context.deviceId,
          at: context.deviceAt,
          actor: auditActorFor(context),
        }),
    });
  }

  /** The till at this station, held until the transaction ends so no sale or return lands in between. */
  private async lockedTill(tx: TenantTx, tillId: string, stationId: string | null) {
    const [till] = await tx
      .select()
      .from(tillSessions)
      .where(
        and(
          eq(tillSessions.id, tillId),
          stationId ? eq(tillSessions.stationId, stationId) : undefined,
        ),
      )
      .for('update');
    if (!till) throw new SyncRejection('NOT_FOUND', 'There is no such till at this station.');
    // POS-12: its cash is counted with the shift's.
    if (till.shiftId)
      throw new SyncRejection('FORECOURT_TILL', 'A forecourt till closes with its shift.');
    return till;
  }

  /** The till's last count, and whether it was sent back. */
  private async lastCount(tx: TenantTx, tillId: string) {
    const [last] = await tx
      .select({ count: tillClosings, decision: tillDecisions.decision })
      .from(tillClosings)
      .leftJoin(tillDecisions, eq(tillDecisions.closingId, tillClosings.id))
      .where(eq(tillClosings.tillSessionId, tillId))
      .orderBy(desc(tillClosings.attempt))
      .limit(1);
    return last ?? null;
  }

  /**
   * POS-11: the cashier counts the till (or a manager of the station does it for them). The server works out
   * the expected cash from the sales, voids and returns it holds; within the first limit the till closes,
   * otherwise it waits for a manager or an owner (BR-SHF-08's bands, the till's own limits).
   */
  private async close(tx: TenantTx, id: string, input: Closing, context: SyncContext) {
    const till = await this.lockedTill(tx, input.till_session_id, context.stationId);
    if (
      till.cashierId !== context.userId &&
      !managesHere(context.assignments, 'till.close', till.stationId)
    )
      throw new SyncRejection('PERMISSION_DENIED', 'This is another cashier’s till.');
    if (till.status === 'closed') throw new SyncRejection('TILL_CLOSED', 'The till is closed.');
    const last = await this.lastCount(tx, till.id);
    if (till.status === 'pending_approval' && last?.decision !== 'recount')
      throw new SyncRejection(
        'ALREADY_COUNTED',
        'This till was counted and waits for a manager to accept its difference.',
      );
    const attempt = (last?.count.attempt ?? 0) + 1;
    if (input.attempt !== attempt)
      throw new SyncRejection('INVALID_RECORD', `This should be count ${attempt} of the till.`);
    if (
      input.cash_count &&
      countedCashKobo(input.cash_count.notes, input.cash_count.coins_kobo) !==
        input.declared_cash_kobo
    )
      throw new SyncRejection('INVALID_RECORD', 'The notes and coins do not add up to the total.');

    const takings = await this.takings(tx, till.id);
    const cash = {
      cashSalesKobo: takings.cash,
      cashRefundsKobo: takings.cashRefunds,
      // EXP1-03: approved expenses paid from the till's cash; pending ones wait (expense-cash.ts).
      pettyCashKobo: (await tillCashExpenses(tx, till.id)).approvedKobo,
      openingFloatKobo: till.openingFloatKobo,
    };
    const [limits] = await tx
      .select({
        tier1Kobo: tenants.tillVarianceTier1Kobo,
        tier2Kobo: tenants.tillVarianceTier2Kobo,
      })
      .from(tenants);
    const { expectedKobo, varianceKobo, band } = tillVariance(
      input.declared_cash_kobo,
      cash,
      limits!,
    );
    await tx.insert(tillClosings).values({
      id,
      tenantId: context.tenantId,
      stationId: till.stationId,
      tillSessionId: till.id,
      attempt,
      ...cash,
      cardKobo: takings.card,
      transferKobo: takings.transfer,
      expectedCashKobo: expectedKobo,
      declaredCashKobo: input.declared_cash_kobo,
      cashCount: input.cash_count
        ? { notes: input.cash_count.notes, coinsKobo: input.cash_count.coins_kobo.toString() }
        : null,
      varianceKobo,
      band,
      closedAt: context.deviceAt,
      createdBy: context.userId,
      deviceId: context.deviceId,
    });
    const status = band === 'automatic' ? 'closed' : 'pending_approval';
    if (status !== till.status)
      await tx.update(tillSessions).set({ status }).where(eq(tillSessions.id, till.id));
    await tillCounted(this.notifications, tx, till, {
      closingId: id,
      band,
      varianceKobo,
      by: context.userId,
    });
    await this.audit.record(tx, auditActorFor(context), {
      action: 'till.close',
      entityType: 'till_session',
      entityId: till.id,
      stationId: till.stationId,
      before: { status: till.status },
      after: {
        status,
        closingId: id,
        attempt,
        band,
        expectedCashKobo: expectedKobo.toString(),
        pettyCashKobo: cash.pettyCashKobo.toString(),
        declaredCashKobo: input.declared_cash_kobo.toString(),
        varianceKobo: varianceKobo.toString(),
      },
      deviceAt: context.deviceAt,
    });
    // PRD-GAPS No. 112: null from an older phone, or when there was none to give. The till report says "not entered".
    return this.terminals.atClose(
      tx,
      till,
      input.terminals ?? [],
      {
        userId: context.userId,
        assignments: context.assignments,
        deviceId: context.deviceId,
        at: context.deviceAt,
      },
      auditActorFor(context),
    );
  }

  /**
   * BR-MRT-04: the till's takings by method from the sales that stand (not voided), and its refunds. A return
   * is refunded from the till it was taken at, whichever till sold it (POS-09).
   * TODO(PRD-GAP): the PRD does not say how a refund on a card or by transfer shows at the close; it is taken
   * off that method's total, as a card terminal would show it.
   */
  private async takings(tx: TenantTx, tillId: string) {
    const paid = await tx
      .select({
        method: martSalePayments.method,
        kobo: sql<string>`sum(${martSalePayments.amountKobo})`,
      })
      .from(martSalePayments)
      .innerJoin(martSales, eq(martSales.id, martSalePayments.saleId))
      .leftJoin(martSaleVoids, eq(martSaleVoids.saleId, martSales.id))
      .where(and(eq(martSales.tillSessionId, tillId), isNull(martSaleVoids.id)))
      .groupBy(martSalePayments.method);
    const refunded = await tx
      .select({
        method: martReturns.refundMethod,
        kobo: sql<string>`sum(${martReturns.refundKobo})`,
      })
      .from(martReturns)
      .where(eq(martReturns.tillSessionId, tillId))
      .groupBy(martReturns.refundMethod);
    const of = (rows: { method: string; kobo: string }[], method: string) =>
      BigInt(rows.find((row) => row.method === method)?.kobo ?? 0);
    return {
      cash: of(paid, 'cash'),
      cashRefunds: of(refunded, 'cash'),
      card: of(paid, 'card') - of(refunded, 'card'),
      transfer: of(paid, 'transfer') - of(refunded, 'transfer'),
    };
  }

  /**
   * POS-11, BR-SHF-08, ROLE-03: a manager (an owner above the second limit) accepts the till's last count or
   * sends it back to be counted again. Nobody decides their own till or their own count; only when nobody else
   * could does it fall to a sole owner, labelled "owner self-approved" (BR-APR-04).
   */
  async decide(
    tx: TenantTx,
    id: string,
    input: Decision,
    approver: Approver,
    // A device decides only at its own station; the back office (POS-11 in the web) wherever it may.
    from: { stationId: string | null; deviceId: string | null; at: Date; actor: AuditActor },
  ) {
    const [count] = await tx
      .select()
      .from(tillClosings)
      .where(eq(tillClosings.id, input.closing_id));
    if (
      !count ||
      count.tillSessionId !== input.till_session_id ||
      (from.stationId && count.stationId !== from.stationId) ||
      !effectiveGrant(approver.assignments, TIER1, count.stationId)
    )
      throw new SyncRejection('NOT_FOUND', 'There is no such till count to decide.');
    const till = await this.lockedTill(tx, count.tillSessionId, count.stationId);
    const refusal = await this.mayNot(tx, approver, till, count);
    if (refusal === 'owner')
      throw new SyncRejection('OWNER_REQUIRED', 'An owner must decide a difference this large.');
    if (refusal === 'someone_else')
      throw new SyncRejection(
        'OWN_VARIANCE',
        'This is your till, or you counted it, so someone else must decide it.',
      );
    const last = await this.lastCount(tx, till.id);
    if (till.status !== 'pending_approval' || last?.count.id !== count.id || last.decision)
      throw new SyncRejection('ALREADY_DECIDED', 'This difference has already been decided.');
    const accepted = input.decision === 'accept';
    const selfApproved = accepted && isOwn(approver.userId, till, count);
    const name = await namesOf(tx, [approver.userId]);
    await tx.insert(tillDecisions).values({
      id,
      tenantId: till.tenantId,
      stationId: till.stationId,
      tillSessionId: till.id,
      closingId: count.id,
      decision: input.decision,
      comment: input.comment,
      decidedBy: approver.userId,
      decidedByName: name(approver.userId),
      decidedAt: from.at,
      deviceId: from.deviceId,
    });
    if (accepted)
      await tx.update(tillSessions).set({ status: 'closed' }).where(eq(tillSessions.id, till.id));
    await tillDecided(this.notifications, tx, till, {
      id,
      decision: input.decision,
      comment: input.comment,
      by: approver.userId,
      byName: name(approver.userId),
      countedBy: count.createdBy,
      varianceKobo: count.varianceKobo,
    });
    await this.audit.record(tx, from.actor, {
      action: `till.variance.${input.decision}`,
      entityType: 'till_session',
      entityId: till.id,
      stationId: till.stationId,
      before: { status: till.status },
      after: {
        status: accepted ? 'closed' : till.status,
        closingId: count.id,
        decisionId: id,
        varianceKobo: count.varianceKobo.toString(),
        selfApproved,
      },
      // BR-APR-04's own words for it.
      reason: selfApproved ? `owner self-approved: ${input.comment}` : input.comment,
      ...(from.deviceId ? { deviceAt: from.at } : {}),
    });
  }

  /** Why this person can't decide the count, or null (as ShiftApprovalService.mayNot, ADR 0008 item 1). */
  private async mayNot(
    tx: TenantTx,
    approver: Approver,
    till: Till,
    count: Count,
  ): Promise<'owner' | 'someone_else' | null> {
    const isOwner = effectiveGrant(approver.assignments, TIER2, till.stationId);
    // EXP1-03: an expense approved or reversed since the count may have changed the band.
    const band = await bandNow(tx, { tillClosingId: count.id }, count.band);
    if (band === 'owner' && !isOwner) return 'owner';
    if (!isOwn(approver.userId, till, count)) return null;
    if (!isOwner) return 'someone_else';
    const eligible = await this.notifications.holders(
      tx,
      band === 'owner' ? TIER2 : TIER1,
      till.stationId,
    );
    return eligible.some((userId) => !isOwn(userId, till, count)) ? 'someone_else' : null;
  }
}

/** Whose till it is, or who counted it. */
const isOwn = (userId: string, till: Pick<Till, 'cashierId'>, count: Pick<Count, 'createdBy'>) =>
  isSelfApproval({
    approverUserId: userId,
    raisedByUserId: count.createdBy,
    subjectUserIds: [till.cashierId],
  });
