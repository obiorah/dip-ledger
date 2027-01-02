import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  alias,
  and,
  desc,
  devices,
  eq,
  count,
  inArray,
  isNotNull,
  isNull,
  memberships,
  or,
  stations,
  syncAttentionDealt,
  syncUploads,
  users,
  sql,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import { effectiveGrant, stationsWithPermission } from '@dip-ledger/domain';
import {
  APPROVAL_DENIED,
  APPROVER_TO_CHECK,
  ATTENTION_LIMIT,
  FREE_ITEM_TO_CHECK,
  PRICE_CORRECTED,
  RECORD_TIME,
  REFUSED_BY_MANAGER,
  type SyncAttentionItem,
  type SyncAttentionSummary,
  type SyncDealtInput,
  type SyncDecisions,
  type SyncUploadEntry,
} from '@dip-ledger/contracts';
import type { TenantAuth } from '../common/http.js';
import { TERMINAL_TOTAL_CHANGED } from '../forecourt/shifts/terminal-changes.js';
import { MADE_BEFORE_COUNT } from '../mart/till-records.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import { SyncUploadService } from './sync-upload.service.js';

/**
 * Applied, but with a note managers should see: SHF-03 price corrected (ADR 0007 item 4), a free item,
 * POS-12 a till record made before the count and uploaded after it, and DEV-04 a time to check.
 * SHF-06, POS-09: an approver who does not fit, or who says it was not them.
 */
const FLAGGED: string[] = [
  APPROVER_TO_CHECK,
  APPROVAL_DENIED,
  PRICE_CORRECTED,
  FREE_ITEM_TO_CHECK,
  MADE_BEFORE_COUNT,
  RECORD_TIME,
  TERMINAL_TOTAL_CHANGED,
];

/** What "Needs attention" lists: held and refused uploads, and applied ones that were flagged. */
const listed = () =>
  or(
    inArray(syncUploads.status, ['held', 'rejected']),
    and(eq(syncUploads.status, 'applied'), inArray(syncUploads.code, FLAGGED)),
  );

/** The name of whoever marked an entry dealt with. */
const dealer = alias(users, 'dealer');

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

  /**
   * DEV-09 (CTO, 28 Dec 2026): the open entries, held first, up to ATTENTION_LIMIT; or with view
   * 'dealt', the ones marked dealt with, newest mark first. Only open entries count toward the limit.
   */
  async list(auth: TenantAuth, view: 'open' | 'dealt' = 'open'): Promise<SyncAttentionItem[]> {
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
          dealtByName: dealer.name,
          dealtAt: syncAttentionDealt.dealtAt,
          dealtNote: syncAttentionDealt.note,
        })
        .from(syncUploads)
        .innerJoin(devices, eq(devices.id, syncUploads.deviceId))
        .innerJoin(stations, eq(stations.id, devices.stationId))
        .leftJoin(memberships, eq(memberships.userId, syncUploads.createdBy))
        .leftJoin(users, eq(users.id, memberships.userId))
        .leftJoin(syncAttentionDealt, eq(syncAttentionDealt.uploadId, syncUploads.id))
        .leftJoin(dealer, eq(dealer.id, syncAttentionDealt.dealtBy))
        .where(
          and(
            listed(),
            view === 'open' ? isNull(syncAttentionDealt.id) : isNotNull(syncAttentionDealt.id),
            where === 'all' ? undefined : inArray(devices.stationId, where),
          ),
        )
        // Held ones wait for a decision, so refused ones never push them off the list.
        .orderBy(
          ...(view === 'open'
            ? [desc(sql`${syncUploads.status} = 'held'`), desc(syncUploads.receivedAt)]
            : [desc(syncAttentionDealt.dealtAt), desc(syncUploads.receivedAt)]),
        )
        .limit(ATTENTION_LIMIT),
    );
    return rows.map(({ dealtByName, dealtAt, dealtNote, ...row }) => ({
      ...row,
      status: row.status as SyncAttentionItem['status'],
      data: row.data as SyncAttentionItem['data'],
      createdAt: row.createdAt.toISOString(),
      receivedAt: row.receivedAt.toISOString(),
      dealtWith: dealtAt
        ? { byName: dealtByName, at: dealtAt.toISOString(), note: dealtNote }
        : null,
    }));
  }

  /** DEV-09: how many entries are open at the caller's stations, so the page says when there are more. */
  async summary(auth: TenantAuth): Promise<SyncAttentionSummary> {
    const where = stationsWithPermission(auth.assignments, 'sync.attention.view');
    if (where !== 'all' && where.length === 0) return { open: 0 };
    const [row] = await this.db.withTenant(tenantContext(auth), (tx) =>
      tx
        .select({ open: count() })
        .from(syncUploads)
        .innerJoin(devices, eq(devices.id, syncUploads.deviceId))
        .leftJoin(syncAttentionDealt, eq(syncAttentionDealt.uploadId, syncUploads.id))
        .where(
          and(
            listed(),
            isNull(syncAttentionDealt.id),
            where === 'all' ? undefined : inArray(devices.stationId, where),
          ),
        ),
    );
    return { open: row?.open ?? 0 };
  }

  /**
   * DEV-09 (CTO, 28 Dec 2026): marks refused entries, and applied ones that were flagged, dealt with.
   * Each mark is a new record with who and when, audited in the same transaction; the upload itself
   * never changes. A held entry still needs approve or refuse. An entry already dealt with is skipped.
   * All or nothing: one entry outside the caller's stations, or still held, and nothing is marked.
   * TODO(PRD-GAP): DEV-09 is silent on clearing refused entries; the CTO's default, with an optional note.
   */
  async dealt(auth: TenantAuth, input: SyncDealtInput): Promise<{ dealt: number }> {
    const ids = [...new Set(input.ids)];
    const note = input.note ? input.note : null;
    const dealt = await this.db.withTenant(tenantContext(auth), async (tx) => {
      const found = await tx
        .select({
          row: syncUploads,
          stationId: devices.stationId,
          dealtId: syncAttentionDealt.id,
        })
        .from(syncUploads)
        .innerJoin(devices, eq(devices.id, syncUploads.deviceId))
        .leftJoin(syncAttentionDealt, eq(syncAttentionDealt.uploadId, syncUploads.id))
        .where(inArray(syncUploads.id, ids))
        .for('update', { of: syncUploads });
      const byId = new Map(found.map((one) => [one.row.id, one]));
      for (const id of ids) {
        const one = byId.get(id);
        if (!one || !effectiveGrant(auth.assignments, 'sync.attention.decide', one.stationId)) {
          throw new NotFoundException('That record was not found');
        }
        if (one.row.status === 'held') {
          throw new ConflictException({
            code: 'STILL_HELD',
            message: 'A held record needs approve or refuse first.',
          });
        }
        const flagged = one.row.status === 'applied' && FLAGGED.includes(one.row.code ?? '');
        if (one.row.status !== 'rejected' && !flagged) {
          throw new ConflictException({
            code: 'NOT_LISTED',
            message: 'That record does not need attention. Reload the list.',
          });
        }
      }
      let marked = 0;
      for (const id of ids) {
        const { row, stationId, dealtId } = byId.get(id)!;
        if (dealtId) continue;
        const [saved] = await tx
          .insert(syncAttentionDealt)
          .values({ tenantId: auth.tenantId, uploadId: row.id, dealtBy: auth.userId, note })
          .onConflictDoNothing()
          .returning({ id: syncAttentionDealt.id });
        if (!saved) continue;
        marked += 1;
        await this.audit.record(tx, actorOf(auth), {
          action: 'sync.dealt_with',
          entityType: row.tableName,
          entityId: row.recordId,
          stationId,
          before: { status: row.status, code: row.code, reason: row.reason },
          after: { dealtWith: true, uploadId: row.id, markId: saved.id },
          reason: note,
        });
      }
      return marked;
    });
    return { dealt };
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
        row.receivedAt,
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
          dealtId: syncAttentionDealt.id,
        })
        .from(syncUploads)
        .leftJoin(syncAttentionDealt, eq(syncAttentionDealt.uploadId, syncUploads.id))
        .where(and(eq(syncUploads.deviceId, deviceId), inArray(syncUploads.opId, opIds))),
    );
    return {
      decisions: rows.map((row) => ({
        opId: row.opId,
        status: row.status as SyncDecisions['decisions'][number]['status'],
        ...(row.code ? { code: row.code } : {}),
        ...(row.reason ? { reason: row.reason } : {}),
        ...(row.dealtId ? { dealtWith: true } : {}),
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
