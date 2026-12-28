import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  desc,
  devices,
  eq,
  inArray,
  memberships,
  or,
  stations,
  syncUploads,
  users,
  sql,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import { effectiveGrant, stationsWithPermission } from '@dip-ledger/domain';
import {
  FREE_ITEM_TO_CHECK,
  PRICE_CORRECTED,
  REFUSED_BY_MANAGER,
  type SyncAttentionItem,
  type SyncDecisions,
  type SyncUploadEntry,
} from '@dip-ledger/contracts';
import type { TenantAuth } from '../common/http.js';
import { MADE_BEFORE_COUNT } from '../mart/till-records.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import { SyncUploadService } from './sync-upload.service.js';

/** How many entries the list shows: held ones first, then newest first. */
const ATTENTION_LIMIT = 200;

/**
 * DEV-09 (CTO decision, 18 Dec 2026): the station manager's notice of uploads the server held or
 * refused, read from the upload journal (sync_uploads) and scoped to the caller's stations.
 * Held ones also raise an approval request (NOT-02), from SyncUploadService.
 */
@Injectable()
export class SyncAttentionService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly uploads: SyncUploadService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async list(auth: TenantAuth): Promise<SyncAttentionItem[]> {
    // Decision (CTO, 18 and 19 Dec 2026): seeing held and refused uploads has its own permission,
    // sync.attention.view, and deciding them another, sync.attention.decide. Both are for two roles
    // only: business owner company-wide, station manager at their own stations.
    const where = stationsWithPermission(auth.assignments, 'sync.attention.view');
    if (where !== 'all' && where.length === 0) return [];
    const rows = await this.db.withTenant(tenantContext(auth), (tx) =>
      tx
        .select({
          id: syncUploads.id,
          deviceId: syncUploads.deviceId,
          deviceName: devices.name,
          stationId: devices.stationId,
          stationName: stations.name,
          table: syncUploads.tableName,
          recordId: syncUploads.recordId,
          status: syncUploads.status,
          code: syncUploads.code,
          reason: syncUploads.reason,
          createdBy: syncUploads.createdBy,
          createdByName: users.name,
          createdAt: syncUploads.clientCreatedAt,
          receivedAt: syncUploads.receivedAt,
          fromRevokedDevice: syncUploads.fromRevokedDevice,
          data: syncUploads.payload,
        })
        .from(syncUploads)
        .innerJoin(devices, eq(devices.id, syncUploads.deviceId))
        .innerJoin(stations, eq(stations.id, devices.stationId))
        .leftJoin(memberships, eq(memberships.userId, syncUploads.createdBy))
        .leftJoin(users, eq(users.id, memberships.userId))
        .where(
          and(
            or(
              inArray(syncUploads.status, ['held', 'rejected']),
              // SHF-03 (ADR 0007 item 4): applied, but the manager sees the sale was price corrected.
              and(
                eq(syncUploads.status, 'applied'),
                // POS-12: applied, but made before the till's count and uploaded after it.
                inArray(syncUploads.code, [PRICE_CORRECTED, FREE_ITEM_TO_CHECK, MADE_BEFORE_COUNT]),
              ),
            ),
            where === 'all' ? undefined : inArray(devices.stationId, where),
          ),
        )
        // Held ones wait for a decision, so refused ones never push them off the list.
        .orderBy(desc(sql`${syncUploads.status} = 'held'`), desc(syncUploads.receivedAt))
        .limit(ATTENTION_LIMIT),
    );
    return rows.map((row) => ({
      ...row,
      status: row.status as SyncAttentionItem['status'],
      data: row.data as SyncAttentionItem['data'],
      createdAt: row.createdAt.toISOString(),
      receivedAt: row.receivedAt.toISOString(),
    }));
  }

  /**
   * DEV-09: a manager approves a held change. It is applied now through its module's own service, as
   * the person who made it. If it can no longer be applied, nothing changes and it stays held.
   */
  async approve(auth: TenantAuth, id: string, reason?: string): Promise<void> {
    await this.db.withTenant(tenantContext(auth), async (tx) => {
      const { row, stationId } = await this.held(tx, auth, id);
      // BR-APR-04: nobody approves their own record, except the owner, and then it says so.
      const own = row.createdBy === auth.userId;
      if (own && !effectiveGrant(auth.assignments, 'sync.attention.decide', null)) {
        throw new ForbiddenException({
          code: 'OWN_RECORD',
          message: 'You made this record, so someone else must approve it',
        });
      }
      // Rows journaled before DEV-03 name no creator, so there is nobody to apply them for.
      if (!row.createdBy) throw cannotApply('it does not say who made it');
      const outcome = await this.uploads.applyApproved(
        tx,
        {
          tenantId: auth.tenantId,
          deviceId: row.deviceId,
          stationId,
          userId: row.userId,
        },
        {
          opId: row.opId,
          op: row.op as SyncUploadEntry['op'],
          table: row.tableName,
          id: row.recordId,
          data: row.payload as SyncUploadEntry['data'],
          createdAt: row.clientCreatedAt.toISOString(),
          createdBy: row.createdBy,
        },
      );
      if (outcome.status !== 'applied') throw cannotApply(outcome.reason ?? 'it was refused');
      await this.decide(tx, auth, row, stationId, {
        action: 'sync.approve',
        status: 'applied',
        code: outcome.code ?? null,
        reason: outcome.reason ?? null,
        note: [own ? 'owner self-approved' : null, reason].filter(Boolean).join(': ') || null,
      });
    });
    this.notifications.announce(auth.tenantId);
  }

  /** DEV-09: a manager refuses a held change. It is never applied; it stays listed, with the reason. */
  async refuse(auth: TenantAuth, id: string, reason: string): Promise<void> {
    await this.db.withTenant(tenantContext(auth), async (tx) => {
      const { row, stationId } = await this.held(tx, auth, id);
      await this.decide(tx, auth, row, stationId, {
        action: 'sync.refuse',
        status: 'rejected',
        code: REFUSED_BY_MANAGER,
        reason,
        note: reason,
      });
    });
  }

  /** DEV-09: what became of changes this device uploaded, so its own list keeps up. */
  async decisions(auth: TenantAuth, opIds: string[]): Promise<SyncDecisions> {
    const deviceId = auth.deviceId;
    if (!deviceId) {
      throw new ForbiddenException({
        code: 'DEVICE_ONLY',
        message: 'Only a registered station device can ask this',
      });
    }
    const rows = await this.db.withTenant(tenantContext(auth), (tx) =>
      tx
        .select({
          opId: syncUploads.opId,
          status: syncUploads.status,
          code: syncUploads.code,
          reason: syncUploads.reason,
        })
        .from(syncUploads)
        .where(and(eq(syncUploads.deviceId, deviceId), inArray(syncUploads.opId, opIds))),
    );
    return {
      decisions: rows.map((row) => ({
        opId: row.opId,
        status: row.status as SyncDecisions['decisions'][number]['status'],
        ...(row.code ? { code: row.code } : {}),
        ...(row.reason ? { reason: row.reason } : {}),
      })),
    };
  }

  /** The held change, locked so two managers cannot decide it twice; 404 outside the caller's stations. */
  private async held(tx: TenantTx, auth: TenantAuth, id: string) {
    const [found] = await tx
      .select({ row: syncUploads, stationId: devices.stationId })
      .from(syncUploads)
      .innerJoin(devices, eq(devices.id, syncUploads.deviceId))
      .where(eq(syncUploads.id, id))
      .for('update', { of: syncUploads });
    if (!found || !effectiveGrant(auth.assignments, 'sync.attention.decide', found.stationId)) {
      throw new NotFoundException('That record was not found');
    }
    if (found.row.status !== 'held') {
      throw new ConflictException({
        code: 'ALREADY_DECIDED',
        message: 'This record has already been decided. Reload the list.',
      });
    }
    return found;
  }

  private async decide(
    tx: TenantTx,
    auth: TenantAuth,
    row: typeof syncUploads.$inferSelect,
    stationId: string,
    decision: {
      action: 'sync.approve' | 'sync.refuse';
      status: 'applied' | 'rejected';
      code: string | null;
      reason: string | null;
      note: string | null;
    },
  ): Promise<void> {
    const { status, code, reason } = decision;
    await tx
      .update(syncUploads)
      .set({ status, code, reason })
      .where(and(eq(syncUploads.tenantId, auth.tenantId), eq(syncUploads.id, row.id)));
    await this.audit.record(tx, actorOf(auth), {
      action: decision.action,
      entityType: row.tableName,
      entityId: row.recordId,
      stationId,
      before: { status: row.status, code: row.code, reason: row.reason },
      after: { status, code, uploadId: row.id, createdBy: row.createdBy },
      reason: decision.note,
    });
  }
}

function cannotApply(why: string): ConflictException {
  return new ConflictException({
    code: 'CANNOT_APPLY',
    message: `This record could not be applied: ${why}. It is still held.`,
  });
}
