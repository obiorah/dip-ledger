import { randomUUID } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  and,
  desc,
  eq,
  expenseCategories,
  expenseDecisions,
  expenses,
  expenseSettings,
  shiftDeclarations,
  shifts,
  tillClosings,
  tillSessions,
  type TenantTx,
} from '@dip-ledger/db';
import { effectiveGrant, firstDecision, settingInForce } from '@dip-ledger/domain';
import { expenseUpload } from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import { namesOf, newRecord, tradingDayAt } from '../forecourt/shifts/shift-records.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import {
  auditActorFor,
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
} from '../sync/sync-handlers.js';

type Expense = (typeof expenseUpload)['_output'];

/** EXP1-01 (CTO, 28 Dec): expenses come with either the forecourt or the mart; no key of their own. */
export const EXPENSE_FEATURES = ['forecourt.shifts', 'mart.pos'] as const;

/**
 * EXP1-01, EXP1-02, BR-APR-04 (P1.6): an expense from the station app. The server checks its category and
 * where the money came from, takes the auto-approve limit in force when it was made, and either approves it
 * at once (at or below the limit, or a sole owner's own) or asks the station's named approver, else the
 * owners. What an approved cash expense does to expected cash is the shift's and till's figures (EXP1-03).
 */
@Injectable()
export class ExpensesService implements OnModuleInit {
  constructor(
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly handlers: SyncHandlerRegistry,
  ) {}

  onModuleInit(): void {
    this.handlers.register('expenses', {
      permission: 'expense.request',
      entitlement: EXPENSE_FEATURES,
      apply: async (tx, entry, context) => {
        await this.record(tx, entry.id, newRecord(entry, expenseUpload), context);
      },
    });
  }

  async record(tx: TenantTx, id: string, expense: Expense, context: SyncContext): Promise<void> {
    const [known] = await tx
      .select({ createdBy: expenses.createdBy })
      .from(expenses)
      .where(eq(expenses.id, id));
    if (known) {
      if (known.createdBy === context.userId) return;
      throw new SyncRejection(
        'INVALID_RECORD',
        'This expense was already recorded by someone else.',
      );
    }
    const [category] = await tx
      .select({ name: expenseCategories.name, archivedAt: expenseCategories.archivedAt })
      .from(expenseCategories)
      .where(eq(expenseCategories.id, expense.category_id));
    if (!category) throw new SyncRejection('NOT_FOUND', 'There is no such expense category.');
    if (category.archivedAt && category.archivedAt <= context.deviceAt)
      throw new SyncRejection(
        'INVALID_RECORD',
        `${category.name} was archived before this expense. Choose another category.`,
      );
    const record = await this.withSource(tx, expense, context);

    const settings = await tx
      .select({
        effectiveFrom: expenseSettings.effectiveFrom,
        autoApproveLimitKobo: expenseSettings.autoApproveLimitKobo,
        approverId: expenseSettings.approverId,
      })
      .from(expenseSettings)
      .where(eq(expenseSettings.stationId, context.stationId));
    // EXP1-02 (CTO, 28 Dec): the limit in force when the expense was made decides; the phone only previews.
    const setting = settingInForce(settings, context.deviceAt);
    const tradingDay = await tradingDayAt(tx, context.deviceAt);
    await tx.insert(expenses).values({
      id,
      tenantId: context.tenantId,
      stationId: context.stationId,
      categoryId: expense.category_id,
      amountKobo: expense.amount_kobo,
      payee: expense.payee,
      source: expense.source,
      shiftId: record.shiftId,
      tillSessionId: record.tillSessionId,
      spentOn: expense.spent_on,
      note: expense.note,
      madeAt: context.deviceAt,
      tradingDay,
      limitKobo: setting.autoApproveLimitKobo,
      createdBy: context.userId,
      deviceId: context.deviceId,
    });

    const approver = await this.namedApprover(tx, setting.approverId, context.stationId);
    const owners = await this.notifications.owners(tx);
    const byOwner = context.assignments.some((each) => each.role === 'owner');
    const others = owners.filter((userId) => userId !== context.userId);
    const decision = firstDecision({
      amountKobo: expense.amount_kobo,
      limitKobo: setting.autoApproveLimitKobo,
      byOwner,
      someoneElse: others.length > 0 || (approver !== null && approver !== context.userId),
    });
    const name = (await namesOf(tx, [context.userId]))(context.userId);
    const after = {
      categoryId: expense.category_id,
      amountKobo: expense.amount_kobo.toString(),
      payee: expense.payee,
      source: expense.source,
      shiftId: record.shiftId,
      tillSessionId: record.tillSessionId,
      spentOn: expense.spent_on,
      note: expense.note,
      tradingDay,
      limitKobo: setting.autoApproveLimitKobo.toString(),
      status: decision ? 'approved' : 'pending',
      ...(decision ? { decision } : {}),
    };
    if (decision) {
      await tx.insert(expenseDecisions).values({
        id: randomUUID(),
        tenantId: context.tenantId,
        stationId: context.stationId,
        expenseId: id,
        step: 1,
        decision,
        reason: null,
        decidedBy: context.userId,
        decidedByName: name,
        decidedAt: context.deviceAt,
        deviceId: context.deviceId,
      });
    }
    await this.audit.record(tx, auditActorFor(context), {
      action: 'expense.record',
      entityType: 'expense',
      entityId: id,
      stationId: context.stationId,
      before: null,
      after,
      deviceAt: context.deviceAt,
    });
    if (decision) return;

    // BR-APR-04: the named approver, unless they made it; else the owners other than the maker.
    const to = approver !== null && approver !== context.userId ? [approver] : others;
    await this.notifications.raise(tx, {
      tenantId: context.tenantId,
      stationId: context.stationId,
      type: 'approval_requested',
      entityType: 'expense',
      entityId: id,
      dedupeKey: `approval_requested:expense:${id}`,
      params: {
        record: 'expense',
        amountKobo: expense.amount_kobo.toString(),
        category: category.name,
        payee: expense.payee,
        ...(name ? { person: name } : {}),
      },
      to,
    });
  }

  /**
   * EXP1-01, ROLE-02: where the money came from. Shift cash names a shift and till cash a till at this
   * station; an attendant or cashier (own scope) may pay only from their own shift or till. A shift or till
   * closed after the expense was made still takes it (the phone was offline); one counted before it does not.
   */
  private async withSource(
    tx: TenantTx,
    expense: Expense,
    context: SyncContext,
  ): Promise<{ shiftId: string | null; tillSessionId: string | null }> {
    const own =
      effectiveGrant(context.assignments, 'expense.request', context.stationId)?.scope === 'own';
    if (expense.source === 'shift_cash') {
      const [shift] = await tx
        .select({ attendantId: shifts.attendantId, status: shifts.status })
        .from(shifts)
        .where(and(eq(shifts.id, expense.shift_id!), eq(shifts.stationId, context.stationId)));
      if (!shift) throw new SyncRejection('NOT_FOUND', 'There is no such shift at this station.');
      if (own && shift.attendantId !== context.userId)
        throw new SyncRejection(
          'PERMISSION_DENIED',
          'You can pay only from your own shift’s cash.',
        );
      if (shift.status === 'pending_approval' || shift.status === 'closed') {
        const [count] = await tx
          .select({ at: shiftDeclarations.declaredAt })
          .from(shiftDeclarations)
          .where(eq(shiftDeclarations.shiftId, expense.shift_id!))
          .orderBy(desc(shiftDeclarations.declaredAt))
          .limit(1);
        // TODO(PRD-GAP): an expense made after its shift's cash was counted is refused; the CTO's rule
        // covers only one made before the count and uploaded after it.
        if (count && count.at <= context.deviceAt)
          throw new SyncRejection(
            'SHIFT_CLOSED',
            'This shift’s cash was counted before the expense was made. Choose another source.',
          );
      }
      return { shiftId: expense.shift_id, tillSessionId: null };
    }
    if (expense.source === 'till_cash') {
      const [till] = await tx
        .select({ cashierId: tillSessions.cashierId, status: tillSessions.status })
        .from(tillSessions)
        .where(
          and(
            eq(tillSessions.id, expense.till_session_id!),
            eq(tillSessions.stationId, context.stationId),
          ),
        );
      if (!till) throw new SyncRejection('NOT_FOUND', 'There is no such till at this station.');
      if (own && till.cashierId !== context.userId)
        throw new SyncRejection('PERMISSION_DENIED', 'You can pay only from your own till’s cash.');
      if (till.status !== 'open') {
        const [count] = await tx
          .select({ at: tillClosings.closedAt })
          .from(tillClosings)
          .where(eq(tillClosings.tillSessionId, expense.till_session_id!))
          .orderBy(desc(tillClosings.closedAt))
          .limit(1);
        // TODO(PRD-GAP): as for a shift, an expense made after the till was counted is refused.
        if (count && count.at <= context.deviceAt)
          throw new SyncRejection(
            'TILL_CLOSED',
            'This till’s cash was counted before the expense was made. Choose another source.',
          );
      }
      return { shiftId: null, tillSessionId: expense.till_session_id };
    }
    // TODO(PRD-GAP): an attendant, cashier or storekeeper (own scope) may pay only from their own shift or
    // till (CTO, 28 Dec), so a bank transfer or card is for those who request for the station or company.
    if (own)
      throw new SyncRejection(
        'PERMISSION_DENIED',
        'You can record only cash paid from your own shift or till.',
      );
    return { shiftId: null, tillSessionId: null };
  }

  /**
   * TODO(PRD-GAP) (CTO default, 28 Dec): one named approver per station, who must hold expense.approve
   * there; null when none is named or they no longer may.
   */
  private async namedApprover(
    tx: TenantTx,
    approverId: string | null,
    stationId: string,
  ): Promise<string | null> {
    if (approverId === null) return null;
    const holders = await this.notifications.holders(tx, 'expense.approve', stationId);
    return holders.includes(approverId) ? approverId : null;
  }
}
