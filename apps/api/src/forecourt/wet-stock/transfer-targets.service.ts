import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, isNull, ne, stations, tanks, type TenantDatabase } from '@dip-ledger/db';
import { effectiveGrant } from '@dip-ledger/domain';
import type { TransferTargets } from '@dip-ledger/contracts';
import type { TenantAuth } from '../../common/http.js';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { tenantContext } from '../../staff/staff-access.js';

/**
 * WET-13: the tanks of the business's other open stations, for a device that sends a transfer to one of
 * them. Read live with the person's own sign-in and never synced: DEV-08 keeps other stations' data off a
 * device (as for the older reports, ADR 0011).
 * TODO(PRD-GAP): may anyone who sends transfers see every station's tank names? Default: yes, names only,
 * for whoever holds delivery.receive at the sending station.
 */
@Injectable()
export class TransferTargetsService {
  constructor(@Inject(TENANT_DATABASE) private readonly db: TenantDatabase) {}

  async list(auth: TenantAuth, stationId: string): Promise<TransferTargets> {
    const notFound = new NotFoundException({ code: 'NOT_FOUND', message: 'No such station' });
    if (!effectiveGrant(auth.assignments, 'delivery.receive', stationId)) throw notFound;
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [station] = await tx
        .select({ id: stations.id })
        .from(stations)
        .where(and(eq(stations.id, stationId), isNull(stations.archivedAt)));
      if (!station) throw notFound;
      const rows = await tx
        .select({
          tankId: tanks.id,
          tankName: tanks.name,
          stationId: stations.id,
          stationName: stations.name,
          productId: tanks.productId,
        })
        .from(tanks)
        .innerJoin(stations, eq(stations.id, tanks.stationId))
        .where(
          and(ne(stations.id, stationId), isNull(stations.archivedAt), isNull(tanks.archivedAt)),
        )
        .orderBy(asc(stations.name), asc(tanks.name), asc(tanks.id));
      return { targets: rows };
    });
  }
}
