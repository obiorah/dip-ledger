import { Controller, Get, Inject } from '@nestjs/common';
import { and, asc, inArray, isNull, stations, type TenantDatabase } from '@dip-ledger/db';
import { TENANT_DATABASE } from '../database/database.module.js';
import type { TenantAuth } from '../common/http.js';
import { TenantCaller } from '../auth/decorators.js';
import { tenantContext } from '../staff/staff-access.js';

/**
 * The stations the caller works at, for the back office's pickers and labels (staff roles,
 * device codes, audit filters). Read-only: creating and archiving stations is SET-01 (later sprint).
 * A company-wide role sees every open station; anyone else sees only the stations of their roles.
 */
@Controller('stations')
export class StationsController {
  constructor(@Inject(TENANT_DATABASE) private readonly db: TenantDatabase) {}

  @Get()
  async list(@TenantCaller() auth: TenantAuth) {
    const companyWide = auth.assignments.some((assignment) => assignment.stationId === null);
    const own = auth.assignments
      .map((assignment) => assignment.stationId)
      .filter((id): id is string => id !== null);
    if (!companyWide && own.length === 0) return [];
    const rows = await this.db.withTenant(tenantContext(auth), (tx) =>
      tx
        .select({ id: stations.id, name: stations.name })
        .from(stations)
        .where(
          and(isNull(stations.archivedAt), companyWide ? undefined : inArray(stations.id, own)),
        )
        .orderBy(asc(stations.name)),
    );
    return rows;
  }
}
