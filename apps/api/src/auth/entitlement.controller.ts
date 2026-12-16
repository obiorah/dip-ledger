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
    return {
      plan: current.plan,
      status: current.status,
      features: current.entitlements.features,
      // bigint as string (BR-NUM: no floats on the wire either); null = unlimited.
      limits: Object.fromEntries(
        Object.entries(current.entitlements.limits).map(([key, value]) => [
          key,
          value === null ? null : value.toString(),
        ]),
      ),
    };
  }
}
