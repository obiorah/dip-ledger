import { Controller, Get, Inject } from '@nestjs/common';
import type { TenantDatabase } from '@dip-ledger/db';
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
    const current = await this.db.withTenant(
      { tenantId: auth.tenantId, userId: auth.userId },
      (tx) => this.entitlements.load(tx),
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
      status: current.status,
      // BR-SUB-03: for the line the web shows above every page.
      readOnly: current.readOnly,
      suspended: current.suspended,
      readOnlyAt: current.readOnlyAt?.toISOString() ?? null,
      features: current.entitlements.features,
      // BIL-12: the tenant-wide allowance (per-station limits × stations) ...
      limits: wire(current.entitlements.limits),
      // ... and the plan's own values, per station where the limit is per station.
      planLimits: wire(current.planLimits),
      stations: current.stationCount.toString(),
    };
  }
}
