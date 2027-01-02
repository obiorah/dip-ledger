import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  alias,
  and,
  desc,
  devices,
  eq,
  pinApprovalDenials,
  pinApprovals,
  stations,
  syncUploads,
  users,
  type TenantDatabase,
} from '@dip-ledger/db';
import {
  APPROVAL_DENIED,
  PIN_APPROVALS_LISTED,
  type NotMeInput,
  type PinApprovalItem,
  type PinApprovalKind,
} from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { namesOf } from '../forecourt/shifts/shift-records.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';

/** SHF-06, POS-06, POS-08, POS-09 (CTO, 2 Jan 2027): a manager's own list "Approved with your PIN". */
@Injectable()
export class PinApprovalsService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  /** The caller's own, newest first. */
  async mine(auth: TenantAuth): Promise<PinApprovalItem[]> {
    const asker = alias(users, 'asker');
    const rows = await this.db.withTenant(tenantContext(auth), (tx) =>
      tx
        .select({
          id: pinApprovals.id,
          kind: pinApprovals.kind,
          about: pinApprovals.about,
          amountKobo: pinApprovals.amountKobo,
          askedByName: asker.name,
          stationName: stations.name,
          deviceName: devices.name,
          approvedAt: pinApprovals.approvedAt,
          receivedAt: pinApprovals.receivedAt,
          deniedAt: pinApprovalDenials.deniedAt,
          note: pinApprovalDenials.note,
        })
        .from(pinApprovals)
        .innerJoin(stations, eq(stations.id, pinApprovals.stationId))
        .innerJoin(devices, eq(devices.id, pinApprovals.deviceId))
        .leftJoin(asker, eq(asker.id, pinApprovals.askedBy))
        .leftJoin(pinApprovalDenials, eq(pinApprovalDenials.approvalId, pinApprovals.id))
        .where(eq(pinApprovals.approverId, auth.userId))
        // By arrival, which the phone's clock has no say in.
        .orderBy(desc(pinApprovals.receivedAt), desc(pinApprovals.approvedAt))
        .limit(PIN_APPROVALS_LISTED),
    );
    return rows.map(({ deniedAt, note, ...row }) => ({
      ...row,
      kind: row.kind as PinApprovalKind,
      amountKobo: row.amountKobo.toString(),
      approvedAt: row.approvedAt.toISOString(),
      receivedAt: row.receivedAt.toISOString(),
      notMe: deniedAt ? { at: deniedAt.toISOString(), note } : null,
    }));
  }

  /**
   * "This was not me": the record is marked in "Needs attention" and the owners are told. It changes no money: what to
   * do about it is theirs to decide. Saying it again changes nothing.
   */
  async notMe(auth: TenantAuth, id: string, input: NotMeInput): Promise<void> {
    await this.db.withTenant(tenantContext(auth), async (tx) => {
      const [approval] = await tx
        .select()
        .from(pinApprovals)
        .where(and(eq(pinApprovals.id, id), eq(pinApprovals.approverId, auth.userId)));
      if (!approval) throw new NotFoundException('That approval was not found');
      const note = input.note || null;
      const [denied] = await tx
        .insert(pinApprovalDenials)
        .values({ tenantId: auth.tenantId, approvalId: id, deniedBy: auth.userId, note })
        .onConflictDoNothing()
        .returning({ id: pinApprovalDenials.id });
      if (!denied) return;

      const ofRecord = and(
        eq(syncUploads.deviceId, approval.deviceId),
        eq(syncUploads.tableName, approval.tableName),
        eq(syncUploads.recordId, approval.recordId),
        eq(syncUploads.op, 'PUT'),
        eq(syncUploads.status, 'applied'),
      );
      const [upload] = await tx
        .select({ id: syncUploads.id, code: syncUploads.code, reason: syncUploads.reason })
        .from(syncUploads)
        .where(ofRecord)
        .for('update');
      if (upload)
        await tx
          .update(syncUploads)
          .set({
            code: APPROVAL_DENIED,
            reason: [
              'The manager named on this record says they did not approve it. It counts as it is.',
              upload.reason,
            ]
              .filter(Boolean)
              .join(' '),
          })
          .where(eq(syncUploads.id, upload.id));
      await this.audit.record(tx, actorOf(auth), {
        action: 'pin_approval.denied',
        entityType: approval.tableName,
        entityId: approval.recordId,
        stationId: approval.stationId,
        before: { approvedBy: auth.userId, code: upload?.code ?? null },
        after: { approvalId: id, denied: true, askedBy: approval.askedBy },
        reason: note,
      });
      const person = (await namesOf(tx, [auth.userId]))(auth.userId);
      const owners = await this.notifications.owners(tx);
      const others = owners.filter((userId) => userId !== auth.userId);
      await this.notifications.raise(tx, {
        tenantId: auth.tenantId,
        stationId: approval.stationId,
        type: 'security_notice',
        entityType: 'pin_approval',
        entityId: id,
        dedupeKey: `pin-denied:${id}`,
        params: {
          record: 'pin_denied',
          amountKobo: approval.amountKobo.toString(),
          items: approval.about,
          ...(person ? { person } : {}),
        },
        to: others.length > 0 ? others : owners,
      });
    });
    this.notifications.announce(auth.tenantId);
  }
}
