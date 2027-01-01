import { Controller, Get, Inject } from '@nestjs/common';
import { eq, sampleTenants, type TenantDatabase } from '@dip-ledger/db';
import type { FeatureKey } from '@dip-ledger/domain';
import { TENANT_DATABASE } from '../database/database.module.js';
import type { TenantAuth } from '../common/http.js';
import { TenantCaller } from './decorators.js';
import { EntitlementService } from './entitlement.service.js';

/** BIL-08: what the tenant's plan includes, so the web can explain a locked feature. */
@Controller('entitlements')
export class EntitlementController {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly entitlements: EntitlementService,
  ) {}

  @Get()
  async get(@TenantCaller() auth: TenantAuth) {
    const { reduced, ...current } = await this.db.withTenant(
      { tenantId: auth.tenantId, userId: auth.userId },
      async (tx) => {
        const loaded = await this.entitlements.load(tx);
        return { ...loaded, reduced: await this.entitlements.reduced(tx, loaded.entitlements) };
      },
    );
    // bigint as string (BR-NUM: no floats on the wire either); null = unlimited.
    const wire = (limits: Record<string, bigint | null>) =>
      Object.fromEntries(
        Object.entries(limits).map(([key, value]) => [
          key,
          value === null ? null : value.toString(),
        ]),
      );
    return {
      plan: current.plan,
      // ONB-05: in sample data, what the owner's own plan does not include.
      ...(await this.sampleOf(auth, current.entitlements.features)),
      status: current.status,
      // BR-SUB-03: for the line the web shows above every page.
      readOnly: current.readOnly,
      suspended: current.suspended,
      readOnlyAt: current.readOnlyAt?.toISOString() ?? null,
      features: current.entitlements.features,
      // BR-SUB-09: what is above a lowered limit, and the features that are only left to look back at.
      over: reduced.over.map(({ key, used, allowed }) => ({
        key,
        used: used.toString(),
        allowed: allowed.toString(),
      })),
      viewOnly: reduced.viewOnly,
      // BIL-12: the tenant-wide allowance (per-station limits × stations) ...
      limits: wire(current.entitlements.limits),
      // ... and the plan's own values, per station where the limit is per station.
      planLimits: wire(current.planLimits),
      stations: current.stationCount.toString(),
    };
  }

  private async sampleOf(auth: TenantAuth, features: Record<string, boolean>) {
    const [mark] = await this.db.withUser(auth.userId, (tx) =>
      tx
        .select({ realTenantId: sampleTenants.realTenantId })
        .from(sampleTenants)
        .where(eq(sampleTenants.tenantId, auth.tenantId)),
    );
    if (!mark) return {};
    const own = await this.db.withTenant(
      { tenantId: mark.realTenantId, userId: auth.userId },
      (tx) => this.entitlements.load(tx),
    );
    return {
      sample: {
        lacks: Object.keys(features).filter(
          (key) => features[key] && !own.entitlements.features[key as FeatureKey],
        ),
      },
    };
  }
}
