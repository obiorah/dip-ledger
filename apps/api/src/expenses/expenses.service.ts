import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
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
  stations,
  tillClosings,
  tillSessions,
  asc,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  effectiveGrant,
  expenseStatus,
  firstDecision,
  mayNotApprove,
  mayNotReverse,
  settingInForce,
  someoneElseMayDecide,
  spentDayAfterToday,
  type RoleAssignment,
} from '@dip-ledger/domain';
import { expenseDecisionUpload, expenseUpload, type expenseInput } from '@dip-ledger/contracts';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import { withClearConflicts } from '../setup/setup-access.js';
import { expenseCashChanged } from './expense-cash.js';
import { namesOf, newRecord, tradingDayAt } from '../forecourt/shifts/shift-records.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import {
  auditActorFor,
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
} from '../sync/sync-handlers.js';

type Expense = (typeof expenseUpload)['_output'];
type WebExpense = (typeof expenseInput)['_output'];

/**
 * Who records an expense and from where: a device through /sync/upload, or the back office (no device).
 * The web form records bank transfers and card payments only (CTO, 1 Jan 2027).
 */
type RecordedFrom = Omit<SyncContext, 'deviceId' | 'uploadedBy'> & {
  deviceId: string | null;
  actor: AuditActor;
};
type Decision = Omit<(typeof expenseDecisionUpload)['_output'], 'expense_id'>;

interface Decider {
  userId: string;
  assignments: RoleAssignment[];
}

/** Where a decision comes from: a device decides only at its own station, the back office anywhere allowed. */
interface DecidedFrom {
  stationId: string | null;
  deviceId: string | null;
  at: Date;
  actor: AuditActor;
}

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
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly handlers: SyncHandlerRegistry,
  ) {}

  onModuleInit(): void {
    this.handlers.register('expenses', {
      permission: 'expense.request',
      entitlement: EXPENSE_FEATURES,
      apply: async (tx, entry, context) => {
        await this.record(tx, entry.id, newRecord(entry, expenseUpload), {
          ...context,
          actor: auditActorFor(context),
        });
      },
    });
    // EXP1-02, EXP1-03: approving, rejecting, withdrawing or reversing; who may is checked in decide().
    this.handlers.register('expense_decisions', {
      permission: 'expense.request',
      entitlement: EXPENSE_FEATURES,
      apply: async (tx, entry, context) => {
        const { expense_id, ...input } = newRecord(entry, expenseDecisionUpload);
        await this.decide(tx, entry.id, expense_id, input, context, {
          stationId: context.stationId,
          deviceId: context.deviceId,
          at: context.deviceAt,
          actor: auditActorFor(context),
        });
      },
    });
  }

  /**
   * EXP1-01 (CTO, 1 Jan 2027): "Record an expense" on the web, for a bank transfer or a card payment, by
   * those who request expenses for the station or the company. The same service, limits and approvals as
   * the station app's; the day it was spent is judged by the server's clock.
   */
  async recordFromWeb(auth: TenantAuth, input: WebExpense): Promise<void> {
    const grant = effectiveGrant(auth.assignments, 'expense.request', input.station_id);
    if (!grant || grant.scope === 'own')
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        message:
          'Only those who request expenses for this station or the company can record one here.',
      });
    const { id, station_id: stationId, ...fields } = input;
    const expense: Expense = { ...fields, shift_id: null, till_session_id: null };
    try {
      // An id another business already used is refused, not a server error; their row stays unseen.
      await withClearConflicts({ expenses_pkey: 'This expense was already recorded.' }, () =>
        this.db.withTenant(tenantContext(auth), async (tx) => {
          const [station] = await tx
            .select({ id: stations.id })
            .from(stations)
            .where(eq(stations.id, stationId));
          if (!station) throw new SyncRejection('NOT_FOUND', 'There is no such station.');
          await this.record(tx, id, expense, {
            tenantId: auth.tenantId,
            stationId,
            userId: auth.userId,
            assignments: auth.assignments,
            deviceId: null,
            deviceAt: new Date(),
            actor: actorOf(auth),
          });
        }),
      );
    } catch (error) {
      if (!(error instanceof SyncRejection)) throw error;
      const body = { code: error.code, message: error.reason };
      if (error.code === 'NOT_FOUND') throw new NotFoundException(body);
      if (error.code === 'INVALID_RECORD') throw new BadRequestException(body);
      throw new ForbiddenException(body);
    }
    this.notifications.announce(auth.tenantId);
  }

  async record(tx: TenantTx, id: string, expense: Expense, context: RecordedFrom): Promise<void> {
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
    // EXP1-01 (CTO, 1 Jan 2027): judged by the server's clock, so a phone's clock cannot move it on.
    if (spentDayAfterToday(expense.spent_on, new Date()))
      throw new SyncRejection('INVALID_RECORD', 'The day it was spent cannot be after today.');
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
    const decisionId = randomUUID();
    if (decision) {
      await tx.insert(expenseDecisions).values({
        id: decisionId,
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
    await this.audit.record(tx, context.actor, {
      action: 'expense.record',
      entityType: 'expense',
      entityId: id,
      stationId: context.stationId,
      before: null,
      after,
      ...(context.deviceId ? { deviceAt: context.deviceAt } : {}),
    });
    if (decision) {
      // EXP1-03 (CTO, 28 Dec): made before the count but arriving after it, it still changes the cash.
      // CTO, 1 Jan 2027: approved as it arrived, it never closes the count; a closed one is reported.
      const afterClose = await expenseCashChanged(tx, this.audit, context.actor, {
        expenseId: id,
        decisionId,
        stationId: context.stationId,
        ...record,
        source: expense.source,
        at: context.deviceAt,
        asArrived: true,
      });
      if (afterClose) {
        const managers = await this.notifications.managers(tx, context.stationId);
        await this.notifications.raise(tx, {
          tenantId: context.tenantId,
          stationId: context.stationId,
          type: 'expense_after_count',
          entityType: afterClose.entityType,
          entityId: afterClose.entityId,
          dedupeKey: `expense_after_count:${id}`,
          params: {
            record: 'expense',
            amountKobo: expense.amount_kobo.toString(),
            category: category.name,
            payee: expense.payee,
            ...(name ? { person: name } : {}),
          },
          to: [...new Set([...managers, ...owners])],
        });
      }
      return;
    }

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
    context: RecordedFrom,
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
      if (shift.status === 'pending_approval' || shift.status === 'closed')
        await this.notCountedBefore(tx, expense.shift_id!, context.deviceAt);
      return { shiftId: expense.shift_id, tillSessionId: null };
    }
    if (expense.source === 'till_cash') {
      const [till] = await tx
        .select({
          cashierId: tillSessions.cashierId,
          status: tillSessions.status,
          shiftId: tillSessions.shiftId,
        })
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
      // EXP1-03 (CTO, 28 Dec): a forecourt till's cash is counted with its shift, so its expenses are the
      // shift's as well.
      if (till.shiftId) {
        await this.notCountedBefore(tx, till.shiftId, context.deviceAt);
        return { shiftId: till.shiftId, tillSessionId: expense.till_session_id };
      }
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
   * TODO(PRD-GAP): an expense made after its shift's cash was counted is refused; the CTO's rule covers only
   * one made before the count and uploaded after it.
   */
  private async notCountedBefore(tx: TenantTx, shiftId: string, at: Date): Promise<void> {
    const [count] = await tx
      .select({ at: shiftDeclarations.declaredAt })
      .from(shiftDeclarations)
      .where(eq(shiftDeclarations.shiftId, shiftId))
      .orderBy(desc(shiftDeclarations.declaredAt))
      .limit(1);
    if (count && count.at <= at)
      throw new SyncRejection(
        'SHIFT_CLOSED',
        'This shift’s cash was counted before the expense was made. Choose another source.',
      );
  }

  /** EXP1-02, EXP1-03 from the back office. */
  async decideFromWeb(auth: TenantAuth, expenseId: string, input: Decision): Promise<void> {
    try {
      await this.db.withTenant(tenantContext(auth), (tx) =>
        this.decide(tx, randomUUID(), expenseId, input, auth, {
          stationId: null,
          deviceId: null,
          at: new Date(),
          actor: actorOf(auth),
        }),
      );
    } catch (error) {
      if (!(error instanceof SyncRejection)) throw error;
      const body = { code: error.code, message: error.reason };
      if (error.code === 'NOT_FOUND') throw new NotFoundException(body);
      if (error.code === 'ALREADY_DECIDED') throw new ConflictException(body);
      throw new ForbiddenException(body);
    }
    this.notifications.announce(auth.tenantId);
  }

  /**
   * EXP1-02, BR-APR-04, and the CTO's defaults of 28 Dec 2026 (TODO(PRD-GAP)): a decision on an expense.
   * - Approve or reject one still pending: whoever holds expense.approve at its station, never its maker.
   *   Above the station's limit now, only an owner or the station's named approver (mayNotApprove).
   * - Withdraw: only its maker, before a decision.
   * - Reverse an approved one, with a reason: as for approving. TODO(PRD-GAP): the PRD does not say who
   *   reverses; the same people who could approve it. CTO, 1 Jan 2027: a sole owner may reverse their own
   *   when nobody else could decide it ("Owner self-reversed").
   * An approval or a reversal after the shift's or till's count changes its cash (expense-cash.ts).
   */
  async decide(
    tx: TenantTx,
    id: string,
    expenseId: string,
    input: Decision,
    by: Decider,
    from: DecidedFrom,
  ): Promise<void> {
    const [expense] = await tx
      .select()
      .from(expenses)
      .where(eq(expenses.id, expenseId))
      .for('update');
    if (!expense || (from.stationId !== null && expense.stationId !== from.stationId))
      throw new SyncRejection('NOT_FOUND', 'There is no such expense at this station.');
    const [known] = await tx
      .select({ decidedBy: expenseDecisions.decidedBy, decision: expenseDecisions.decision })
      .from(expenseDecisions)
      .where(eq(expenseDecisions.id, id));
    // The same upload again.
    if (known?.decidedBy === by.userId && known.decision === input.decision) return;
    const decisions = await tx
      .select({ decision: expenseDecisions.decision })
      .from(expenseDecisions)
      .where(eq(expenseDecisions.expenseId, expenseId))
      .orderBy(asc(expenseDecisions.step));
    const status = expenseStatus(decisions);
    const decided = (reason: string) => new SyncRejection('ALREADY_DECIDED', reason);
    if (input.decision === 'withdrawn') {
      if (expense.createdBy !== by.userId)
        throw new SyncRejection(
          'PERMISSION_DENIED',
          'Only the person who made it can withdraw it.',
        );
      if (status !== 'pending') throw decided('This expense was already decided.');
    } else {
      if (!effectiveGrant(by.assignments, 'expense.approve', expense.stationId))
        throw new SyncRejection('PERMISSION_DENIED', 'Missing permission expense.approve');
      if (input.decision === 'reversed') {
        if (status !== 'approved') throw decided('Only an approved expense can be reversed.');
      } else if (status !== 'pending') throw decided('This expense was already decided.');
      const settings = await tx
        .select({
          effectiveFrom: expenseSettings.effectiveFrom,
          autoApproveLimitKobo: expenseSettings.autoApproveLimitKobo,
          approverId: expenseSettings.approverId,
        })
        .from(expenseSettings)
        .where(eq(expenseSettings.stationId, expense.stationId));
      const setting = settingInForce(settings, from.at);
      const about = {
        approverId: by.userId,
        createdBy: expense.createdBy,
        amountKobo: expense.amountKobo,
        isOwner: by.assignments.some((each) => each.role === 'owner'),
        namedApproverId: await this.namedApprover(tx, setting.approverId, expense.stationId),
        limitNowKobo: setting.autoApproveLimitKobo,
      };
      const refusal =
        input.decision === 'reversed'
          ? mayNotReverse({
              ...about,
              someoneElse: await this.someoneElseDecides(tx, about, expense.stationId),
            })
          : mayNotApprove(about);
      if (refusal === 'own')
        throw new SyncRejection(
          'OWN_EXPENSE',
          'You made this expense, so someone else decides it.',
        );
      if (refusal === 'above_limit')
        throw new SyncRejection(
          'ABOVE_LIMIT',
          'This expense is above the station’s limit, so an owner or the named approver decides it.',
        );
    }
    const name = (await namesOf(tx, [by.userId]))(by.userId);
    await tx.insert(expenseDecisions).values({
      id,
      tenantId: expense.tenantId,
      stationId: expense.stationId,
      expenseId,
      step: input.decision === 'reversed' ? 2 : 1,
      decision: input.decision,
      reason: input.reason,
      decidedBy: by.userId,
      decidedByName: name,
      decidedAt: from.at,
      deviceId: from.deviceId,
    });
    await this.audit.record(tx, from.actor, {
      action: `expense.${input.decision}`,
      entityType: 'expense',
      entityId: expenseId,
      stationId: expense.stationId,
      before: { status },
      after: {
        status: expenseStatus([...decisions, input]),
        decisionId: id,
        ...(input.decision === 'reversed' && expense.createdBy === by.userId
          ? { label: 'Owner self-reversed' }
          : {}),
      },
      reason: input.reason,
      ...(from.deviceId ? { deviceAt: from.at } : {}),
    });
    if (input.decision === 'approved' || input.decision === 'reversed')
      await expenseCashChanged(tx, this.audit, from.actor, {
        expenseId,
        decisionId: id,
        stationId: expense.stationId,
        shiftId: expense.shiftId,
        tillSessionId: expense.tillSessionId,
        source: expense.source,
        at: from.at,
      });
    // EXP1-03: an owner's own reversal tells nobody else; there is nobody else who decides.
    if (input.decision === 'withdrawn' || expense.createdBy === by.userId) return;
    const [category] = await tx
      .select({ name: expenseCategories.name })
      .from(expenseCategories)
      .where(eq(expenseCategories.id, expense.categoryId));
    // NOT-05: the push text names no amount; the inbox detail does.
    await this.notifications.raise(tx, {
      tenantId: expense.tenantId,
      stationId: expense.stationId,
      type: 'approval_decided',
      entityType: 'expense',
      entityId: expenseId,
      dedupeKey: `decided:expense:${id}`,
      params: {
        record: 'expense',
        decision:
          input.decision === 'approved'
            ? 'approve'
            : input.decision === 'rejected'
              ? 'reject'
              : 'reverse',
        amountKobo: expense.amountKobo.toString(),
        category: category?.name,
        payee: expense.payee,
        ...(name ? { decidedBy: name } : {}),
        ...(input.reason ? { comment: input.reason } : {}),
      },
      to: [expense.createdBy],
    });
  }

  /** EXP1-03 (CTO, 1 Jan 2027): whether anyone but the maker could decide this expense. */
  private async someoneElseDecides(
    tx: TenantTx,
    about: Omit<Parameters<typeof mayNotApprove>[0], 'approverId' | 'isOwner'>,
    stationId: string,
  ): Promise<boolean> {
    return someoneElseMayDecide({
      ...about,
      holders: await this.notifications.holders(tx, 'expense.approve', stationId),
      owners: new Set(await this.notifications.owners(tx)),
    });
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
