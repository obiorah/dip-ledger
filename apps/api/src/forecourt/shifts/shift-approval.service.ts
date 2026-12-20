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
  eq,
  inArray,
  memberships,
  shiftClosings,
  shiftClosingSegments,
  shiftDecisions,
  shiftDeclarations,
  shifts,
  sql,
  stations,
  users,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import { effectiveGrant, stationsWithPermission, type RoleAssignment } from '@dip-ledger/domain';
import {
  shiftDecisionUpload,
  type ShiftApproval,
  type VarianceDecisionInput,
} from '@dip-ledger/contracts';
import { AuditService, type AuditActor } from '../../audit/audit.service.js';
import type { TenantAuth } from '../../common/http.js';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { actorOf, tenantContext } from '../../staff/staff-access.js';
import { auditActorFor, SyncHandlerRegistry, SyncRejection } from '../../sync/sync-handlers.js';
import { lockedShift, newRecord } from './shift-records.js';

interface Approver {
  userId: string;
  assignments: RoleAssignment[];
}
interface Declared {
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
      const names = await namesOf(
        tx,
        rows.flatMap(({ shift, declaration, decision }) => [
          shift.attendantId,
          declaration.createdBy,
          ...(decision ? [decision.decidedBy] : []),
        ]),
      );
      const name = (userId: string) => names.get(userId) ?? null;
      const byShift = new Map<string, typeof rows>();
      for (const row of rows)
        byShift.set(row.shift.id, [...(byShift.get(row.shift.id) ?? []), row]);
      return [...byShift.values()].map((parts): ShiftApproval => {
        const last = parts[parts.length - 1]!;
        const { shift, stationName, closedAt, declaration, decision } = last;
        const refusal = decision
          ? 'recount'
          : mayNot(auth, { ...declaration, attendantId: shift.attendantId });
        return {
          shiftId: shift.id,
          stationId: shift.stationId,
          stationName,
          attendantName: name(shift.attendantId),
          openedAt: shift.openedAt.toISOString(),
          closedAt: closedAt.toISOString(),
          mode: shift.mode as ShiftApproval['mode'],
          latePriceReading: last.latePriceReading,
          testedMilli: last.testedMilli,
          canDecide: refusal === null,
          waitingFor: refusal ?? 'decision',
          declarations: parts.map((part) => ({
            id: part.declaration.id,
            expectedSalesKobo: part.declaration.expectedSalesKobo.toString(),
            cardKobo: part.declaration.cardKobo.toString(),
            transferKobo: part.declaration.transferKobo.toString(),
            expectedCashKobo: part.declaration.expectedCashKobo.toString(),
            declaredCashKobo: part.declaration.declaredCashKobo.toString(),
            varianceKobo: part.declaration.varianceKobo.toString(),
            declaredAt: part.declaration.declaredAt.toISOString(),
            declaredByName: name(part.declaration.createdBy),
            decision: part.decision && {
              decision: part.decision.decision as VarianceDecisionInput['decision'],
              comment: part.decision.comment,
              decidedAt: part.decision.decidedAt.toISOString(),
              decidedByName: name(part.decision.decidedBy),
            },
          })),
        };
      });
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
    const refusal = mayNot(approver, { ...declaration, attendantId: shift.attendantId });
    if (refusal === 'owner')
      throw new SyncRejection('OWNER_REQUIRED', 'An owner must decide a variance this large.');
    if (refusal === 'someone_else')
      throw new SyncRejection(
        'OWN_VARIANCE',
        'You sold or counted this shift, so someone else must decide it.',
      );
    const [decided] = await tx
      .select({ id: shiftDecisions.id })
      .from(shiftDecisions)
      .where(eq(shiftDecisions.declarationId, declarationId));
    if (decided || shift.status !== 'pending_approval')
      throw new SyncRejection('ALREADY_DECIDED', 'This variance has already been decided.');
    const approved = input.decision === 'approve';
    const selfApproved = approved && isOwn(approver.userId, declaration, shift.attendantId);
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
      decidedAt: from.at,
      deviceId: from.deviceId,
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
}

async function namesOf(tx: TenantTx, userIds: string[]): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const rows = await tx
    .select({ id: users.id, name: users.name })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(inArray(memberships.userId, [...new Set(userIds)]));
  return new Map(rows.map((row) => [row.id, row.name]));
}

const isOwn = (userId: string, declared: Pick<Declared, 'createdBy'>, attendantId: string) =>
  attendantId === userId || declared.createdBy === userId;

/**
 * BR-SHF-08, ROLE-03, BR-APR-04: why this person can't decide, or null. Nobody decides a variance on their
 * own shift or their own count, except an owner, and then the decision says so.
 * TODO(PRD-GAP): SHF-S4 has a manager close a shift and approve its variance on the spot. If they entered
 * the cash themselves, ROLE-03 forbids it; ROLE-03 is followed, so another manager or the owner decides.
 */
function mayNot(approver: Approver, declared: Declared): 'owner' | 'someone_else' | null {
  if (effectiveGrant(approver.assignments, 'shift.variance.approve.tier2', declared.stationId))
    return null;
  if (declared.band === 'owner') return 'owner';
  return isOwn(approver.userId, declared, declared.attendantId) ? 'someone_else' : null;
}
