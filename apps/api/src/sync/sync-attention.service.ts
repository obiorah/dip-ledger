import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  desc,
  devices,
  eq,
  inArray,
  memberships,
  stations,
  syncUploads,
  users,
  type TenantDatabase,
} from '@dip-ledger/db';
import { stationsWithPermission } from '@dip-ledger/domain';
import type { SyncAttentionItem } from '@dip-ledger/contracts';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { tenantContext } from '../staff/staff-access.js';

/** How many entries the list shows, newest first. */
const ATTENTION_LIMIT = 200;

/**
 * DEV-09 (CTO decision, 18 Dec 2026): the station manager's notice of uploads the server held or
 * refused, read from the upload journal (sync_uploads) and scoped to the caller's stations.
 * TODO(DEV-09): push notifications to station managers come later (Expo push / Web Push); this list
 * on the web back office is the notice meanwhile.
 */
@Injectable()
export class SyncAttentionService {
  constructor(@Inject(TENANT_DATABASE) private readonly db: TenantDatabase) {}

  async list(auth: TenantAuth): Promise<SyncAttentionItem[]> {
    // Decision (CTO, 18 Dec 2026): reviewing held and refused uploads has its own permission,
    // sync.attention.view: owner company-wide, station manager at their own stations. The PRD's
    // "admin" maps to the owner role here; platform admins see tenant data only with consent (ADM).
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
        })
        .from(syncUploads)
        .innerJoin(devices, eq(devices.id, syncUploads.deviceId))
        .innerJoin(stations, eq(stations.id, devices.stationId))
        .leftJoin(memberships, eq(memberships.userId, syncUploads.createdBy))
        .leftJoin(users, eq(users.id, memberships.userId))
        .where(
          and(
            inArray(syncUploads.status, ['held', 'rejected']),
            where === 'all' ? undefined : inArray(devices.stationId, where),
          ),
        )
        .orderBy(desc(syncUploads.receivedAt))
        .limit(ATTENTION_LIMIT),
    );
    return rows.map((row) => ({
      ...row,
      status: row.status as SyncAttentionItem['status'],
      createdAt: row.createdAt.toISOString(),
      receivedAt: row.receivedAt.toISOString(),
    }));
  }
}
