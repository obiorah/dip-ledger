import { randomUUID } from 'node:crypto';
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  desc,
  eq,
  stationLicences,
  stations,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  LICENCE_EXTENSIONS,
  LICENCE_MAX_BYTES,
  LICENCE_SIGNATURE_BYTES,
  licenceTypeOf,
  type LicenceType,
} from '@dip-ledger/domain';
import type {
  LicenceStoredInput,
  LicenceUpload,
  LicenceUploadInput,
  StationLicence,
} from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import { StorageService } from '../storage/storage.service.js';
import { assertActiveStation, assertInScope, assertMaySetUp, maySetUp } from './setup-access.js';

const pathOf = (stationId: string, id: string, type: LicenceType) =>
  `licences/${stationId}/${id}.${LICENCE_EXTENSIONS[type]}`;

const refused = (message: string) => new BadRequestException({ code: 'INVALID_FILE', message });

/**
 * ONB-06: a station's NMDPRA licence. The browser sends the file straight to storage, and it counts only once the
 * stored file has the size that was agreed and really is what it was said to be. A platform admin then decides.
 */
@Injectable()
export class LicenceService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  status(auth: TenantAuth, stationId: string): Promise<StationLicence> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      assertInScope(auth, 'station.setup', stationId);
      const [station] = await tx
        .select({ archivedAt: stations.archivedAt })
        .from(stations)
        .where(eq(stations.id, stationId));
      if (!station) throw new NotFoundException('No such station');
      const latest = await this.latest(tx, stationId);
      return {
        status: latest?.status ?? 'unverified',
        reason: latest?.reason ?? null,
        uploadedAt: latest?.uploadedAt.toISOString() ?? null,
        decidedAt: latest?.decidedAt?.toISOString() ?? null,
        mayUpload: !station.archivedAt && maySetUp(auth, stationId),
      };
    });
  }

  upload(auth: TenantAuth, stationId: string, input: LicenceUploadInput): Promise<LicenceUpload> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await this.assertMayUpload(tx, auth, stationId);
      const id = randomUUID();
      return {
        id,
        uploadUrl: await this.storage.presignSizedPut(
          auth.tenantId,
          pathOf(stationId, id, input.contentType),
          input.contentType,
          input.sizeBytes,
        ),
        headers: { 'content-type': input.contentType },
      };
    });
  }

  async stored(
    auth: TenantAuth,
    stationId: string,
    input: LicenceStoredInput,
  ): Promise<StationLicence> {
    await this.db.withTenant(tenantContext(auth), async (tx) => {
      await this.assertMayUpload(tx, auth, stationId);
      const path = pathOf(stationId, input.id, input.contentType);
      const size = await this.storage.size(auth.tenantId, path);
      if (size === null) throw refused('The file has not arrived. Choose it again.');
      if (size !== input.sizeBytes || size > LICENCE_MAX_BYTES)
        throw refused('The file that arrived is not the one you chose. Choose it again.');
      const first = await this.storage.firstBytes(auth.tenantId, path, LICENCE_SIGNATURE_BYTES);
      if (licenceTypeOf(first) !== input.contentType)
        throw refused('This is not a PDF, a JPEG or a PNG file.');
      const before = await this.latest(tx, stationId);
      const made = await tx
        .insert(stationLicences)
        .values({
          id: input.id,
          tenantId: auth.tenantId,
          stationId,
          objectPath: path,
          contentType: input.contentType,
          sizeBytes: BigInt(size),
          uploadedBy: auth.userId,
        })
        .onConflictDoNothing()
        .returning({ id: stationLicences.id });
      if (made.length === 0) return;
      await this.audit.record(tx, actorOf(auth), {
        action: 'station.licence_uploaded',
        entityType: 'station',
        entityId: stationId,
        stationId,
        before: { verification: before?.status ?? 'unverified' },
        after: { verification: 'pending', contentType: input.contentType, sizeBytes: size },
      });
    });
    return this.status(auth, stationId);
  }

  private async assertMayUpload(tx: TenantTx, auth: TenantAuth, stationId: string): Promise<void> {
    await assertActiveStation(tx, stationId);
    assertInScope(auth, 'station.setup', stationId);
    assertMaySetUp(auth, stationId);
  }

  private async latest(tx: TenantTx, stationId: string) {
    const [row] = await tx
      .select()
      .from(stationLicences)
      .where(eq(stationLicences.stationId, stationId))
      .orderBy(desc(stationLicences.uploadedAt))
      .limit(1);
    return row;
  }
}
