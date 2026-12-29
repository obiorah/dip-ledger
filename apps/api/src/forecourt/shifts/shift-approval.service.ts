import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  nozzles,
  pumps,
  shiftClosings,
  shiftClosingSegments,
  shiftDecisions,
  shiftDeclarations,
  shiftNozzles,
  shifts,
  sql,
  stations,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  effectiveGrant,
  isSelfApproval,
  stationsWithPermission,
  type RoleAssignment,
} from '@dip-ledger/domain';
import {
  shiftDecisionUpload,
  type ShiftApproval,
  type VarianceDecisionInput,
} from '@dip-ledger/contracts';
import { afterExpensesOf, bandNow } from '../../expenses/expense-cash.js';
import { AuditService, type AuditActor } from '../../audit/audit.service.js';
import type { TenantAuth } from '../../common/http.js';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { NotificationsService } from '../../notifications/notifications.service.js';
import { ShiftAlertsService } from '../../notifications/shift-alerts.service.js';
import { actorOf, tenantContext } from '../../staff/staff-access.js';
import { auditActorFor, SyncHandlerRegistry, SyncRejection } from '../../sync/sync-handlers.js';
import { declarationItem, lockedShift, namesOf, newRecord } from './shift-records.js';

interface Approver {
  userId: string;
  assignments: RoleAssignment[];
}
interface Declared {
  id: string;
  /** SHF-01: whose shift it is. */
  attendantId: string;
  /** Who entered the cash. */
  createdBy: string;
  stationId: string;
  band: string;
}

/** SHF-11, SHF-12, BR-SHF-08: accepting a cash variance or sending it back, from the app or the back office. */
@Injectable()
export class ShiftApprovalService implements OnModuleInit {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly handlers: SyncHandlerRegistry,
    private readonly notifications: NotificationsService,
    private readonly alerts: ShiftAlertsService,
  ) {}

  onModuleInit(): void {
    this.handlers.register('shift_decisions', {
      permission: 'shift.variance.approve.tier1',
      entitlement: 'forecourt.shifts',
      apply: async (tx, entry, context) => {
        const { declaration_id, ...input } = newRecord(entry, shiftDecisionUpload);
        await this.record(tx, entry.id, declaration_id, input, context, {
          stationId: context.stationId,
          deviceId: context.deviceId,
          at: context.deviceAt,
          actor: auditActorFor(context),
        });
      },
    });
  }

  /** The shifts waiting at the caller's stations, oldest closing first. */
  async list(auth: TenantAuth): Promise<ShiftApproval[]> {
    const where = stationsWithPermission(auth.assignments, 'shift.variance.approve.tier1');
    if (where !== 'all' && where.length === 0) return [];
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const rows = await tx
        .select({
          shift: shifts,
          stationName: stations.name,
          closedAt: shiftClosings.closedAt,
          latePriceReading: shiftClosings.latePriceReading,
          testedMilli: sql<string>`(SELECT coalesce(sum(${shiftClosingSegments.returnedMilli}), 0)::text
            FROM ${shiftClosingSegments} WHERE ${shiftClosingSegments.closingId} = ${shiftClosings.id})`,
          declaration: shiftDeclarations,
          decision: shiftDecisions,
        })
        .from(shiftDeclarations)
        .innerJoin(shifts, eq(shifts.id, shiftDeclarations.shiftId))
        .innerJoin(shiftClosings, eq(shiftClosings.id, shiftDeclarations.closingId))
        .innerJoin(stations, eq(stations.id, shifts.stationId))
        .leftJoin(shiftDecisions, eq(shiftDecisions.declarationId, shiftDeclarations.id))
        .where(
          and(
            eq(shifts.status, 'pending_approval'),
            where === 'all' ? undefined : inArray(shifts.stationId, where),
          ),
        )
        .orderBy(
          asc(shiftClosings.closedAt),
          asc(shifts.id),
          asc(shiftClosings.version),
          asc(shiftDeclarations.attempt),
        );
      const name = await namesOf(
        tx,
        rows.flatMap(({ shift, declaration, decision }) => [
          shift.attendantId,
          declaration.createdBy,
          ...(decision ? [decision.decidedBy] : []),
        ]),
      );
      const byShift = new Map<string, typeof rows>();
      for (const row of rows)
        byShift.set(row.shift.id, [...(byShift.get(row.shift.id) ?? []), row]);
      // README section 7: the Shifts page names each shift's pumps.
      const held =
        byShift.size === 0
          ? []
          : await tx
              .selectDistinct({ shiftId: shiftNozzles.shiftId, pump: pumps.name })
              .from(shiftNozzles)
              .innerJoin(nozzles, eq(nozzles.id, shiftNozzles.nozzleId))
              .innerJoin(pumps, eq(pumps.id, nozzles.pumpId))
              .where(inArray(shiftNozzles.shiftId, [...byShift.keys()]))
              .orderBy(asc(pumps.name));
      const after = await afterExpensesOf(tx, {
        declarationIds: [...byShift.values()].flat().map(({ declaration }) => declaration.id),
      });
      const approvals: ShiftApproval[] = [];
      for (const parts of byShift.values()) {
        const last = parts[parts.length - 1]!;
        const { shift, stationName, closedAt, declaration, decision } = last;
        const refusal = decision
          ? 'recount'
          : await this.mayNot(tx, auth, { ...declaration, attendantId: shift.attendantId });
        approvals.push({
          shiftId: shift.id,
          stationId: shift.stationId,
          stationName,
          attendantName: name(shift.attendantId),
          tradingDay: shift.tradingDay,
          pumps: held.filter((each) => each.shiftId === shift.id).map((each) => each.pump),
          openedAt: shift.openedAt.toISOString(),
          closedAt: closedAt.toISOString(),
          mode: shift.mode as ShiftApproval['mode'],
          band: (await bandNow(
            tx,
            { declarationId: declaration.id },
            declaration.band,
          )) as ShiftApproval['band'],
          latePriceReading: last.latePriceReading,
          testedMilli: last.testedMilli,
          canDecide: refusal === null,
          waitingFor: refusal ?? 'decision',
          // SHF-17: the counts of an earlier version were against other figures; the report has them.
          declarations: parts
            .filter((part) => part.declaration.closingId === declaration.closingId)
            .map((part) => declarationItem(part, name, after)),
        });
      }
      return approvals;
    });
  }

  /** SHF-12 from the back office. */
  async decide(auth: TenantAuth, declarationId: string, input: VarianceDecisionInput) {
    try {
      await this.db.withTenant(tenantContext(auth), (tx) =>
        this.record(tx, randomUUID(), declarationId, input, auth, {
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

  private async record(
    tx: TenantTx,
    id: string,
    declarationId: string,
    input: VarianceDecisionInput,
    approver: Approver,
    // A device decides only at its own station; the back office wherever the person holds the permission.
    from: { stationId: string | null; deviceId: string | null; at: Date; actor: AuditActor },
  ) {
    const [declaration] = await tx
      .select()
      .from(shiftDeclarations)
      .where(eq(shiftDeclarations.id, declarationId));
    if (
      !declaration ||
      (from.stationId && declaration.stationId !== from.stationId) ||
      !effectiveGrant(approver.assignments, 'shift.variance.approve.tier1', declaration.stationId)
    )
      throw new SyncRejection('NOT_FOUND', 'There is no such shift to approve.');
    const shift = await lockedShift(tx, declaration.shiftId, declaration.stationId);
    const refusal = await this.mayNot(tx, approver, {
      ...declaration,
      attendantId: shift.attendantId,
    });
    if (refusal === 'owner')
      throw new SyncRejection('OWNER_REQUIRED', 'An owner must decide a variance this large.');
    if (refusal === 'someone_else')
      throw new SyncRejection(
        'OWN_VARIANCE',
        'You sold or counted this shift, so someone else must decide it.',
      );
    // Only the last count waits: an earlier version's was accepted before the shift was reopened (SHF-17).
    const [last] = await tx
      .select({ id: shiftDeclarations.id, decision: shiftDecisions.id })
      .from(shiftDeclarations)
      .innerJoin(shiftClosings, eq(shiftClosings.id, shiftDeclarations.closingId))
      .leftJoin(shiftDecisions, eq(shiftDecisions.declarationId, shiftDeclarations.id))
      .where(eq(shiftDeclarations.shiftId, shift.id))
      .orderBy(desc(shiftClosings.version), desc(shiftDeclarations.attempt))
      .limit(1);
    if (shift.status !== 'pending_approval' || last?.id !== declarationId || last.decision)
      throw new SyncRejection('ALREADY_DECIDED', 'This variance has already been decided.');
    const approved = input.decision === 'approve';
    const name = await namesOf(tx, [approver.userId]);
    const selfApproved =
      approved && isOwn(approver.userId, { ...declaration, attendantId: shift.attendantId });
    await tx.insert(shiftDecisions).values({
      id,
      tenantId: shift.tenantId,
      stationId: shift.stationId,
      shiftId: shift.id,
      declarationId,
      decision: input.decision,
      comment: input.comment,
      selfApproved,
      decidedBy: approver.userId,
      decidedByName: name(approver.userId),
      decidedAt: from.at,
      deviceId: from.deviceId,
    });
    await this.alerts.decided(tx, shift, {
      id,
      ...input,
      by: approver.userId,
      byName: name(approver.userId),
      countedBy: declaration.createdBy,
      varianceKobo: declaration.varianceKobo,
    });
    if (approved) await tx.update(shifts).set({ status: 'closed' }).where(eq(shifts.id, shift.id));
    await this.audit.record(tx, from.actor, {
      action: `shift.variance.${input.decision}`,
      entityType: 'shift',
      entityId: shift.id,
      stationId: shift.stationId,
      before: { status: shift.status },
      after: {
        status: approved ? 'closed' : shift.status,
        declarationId,
        decisionId: id,
        varianceKobo: declaration.varianceKobo.toString(),
      },
      // BR-APR-04's own words for it.
      reason: selfApproved ? `owner self-approved: ${input.comment}` : input.comment,
      ...(from.deviceId ? { deviceAt: from.at } : {}),
    });
  }

  /**
   * BR-SHF-08, ROLE-03: why this person can't decide, or null. Nobody decides a variance on their own shift
   * or their own count, owners included. Only when nobody else could does it come back to an owner, and the
   * decision is then labelled as BR-APR-04 says. A co-owner holds tier 2, so only a sole owner decides their own
   * (ADR 0008 item 1).
   */
  private async mayNot(
    tx: TenantTx,
    approver: Approver,
    declared: Declared,
  ): Promise<'owner' | 'someone_else' | null> {
    const { stationId } = declared;
    const isOwner = effectiveGrant(approver.assignments, 'shift.variance.approve.tier2', stationId);
    // EXP1-03: an expense approved or reversed since the count may have changed the band.
    const band = await bandNow(tx, { declarationId: declared.id }, declared.band);
    if (band === 'owner' && !isOwner) return 'owner';
    if (!isOwn(approver.userId, declared)) return null;
    if (!isOwner) return 'someone_else';
    const eligible = await this.notifications.holders(
      tx,
      band === 'owner' ? 'shift.variance.approve.tier2' : 'shift.variance.approve.tier1',
      stationId,
    );
    return eligible.some((userId) => !isOwn(userId, declared)) ? 'someone_else' : null;
  }
}

/** Whose shift it is, or who counted its cash. */
const isOwn = (userId: string, declared: Pick<Declared, 'createdBy' | 'attendantId'>) =>
  isSelfApproval({
    approverUserId: userId,
    raisedByUserId: declared.createdBy,
    subjectUserIds: [declared.attendantId],
  });
