import { ForbiddenException } from '@nestjs/common';
import { effectiveGrant } from '@dip-ledger/domain';
import type { TenantAuth } from '../../common/http.js';
import type { ReportDefinition } from '../report-registry.js';

/** RPT-05 (CTO, 1 Jan 2027): costs and margin are for owners and accountants only. */
export function seesCosts(auth: TenantAuth, stationId: string | null): boolean {
  return (
    effectiveGrant(auth.assignments, 'supplier.manage', stationId) !== null &&
    effectiveGrant(auth.assignments, 'reports.company.view', stationId) !== null
  );
}

const REFUSAL = 'Costs and margins are for owners and accountants only.';

/** RPT-05: what the margin reports need, so that a manager does not find them in the list either. */
export const COSTS: ReportDefinition['permission'] = {
  allows: seesCosts,
  refusal: REFUSAL,
};

/** The stations whose costs the person may see; refused when there is none. */
export function stationsWithCosts<T extends { id: string }>(
  auth: TenantAuth,
  stations: readonly T[],
): T[] {
  const mine = stations.filter((station) => seesCosts(auth, station.id));
  if (mine.length === 0)
    throw new ForbiddenException({
      code: 'PERMISSION_DENIED',
      message: REFUSAL,
    });
  return mine;
}
