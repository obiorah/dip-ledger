import { Body, Controller, Get, Inject, Put } from '@nestjs/common';
import { eq, tenants, type TenantDatabase } from '@dip-ledger/db';
import { stockRecordLayoutInput, type StockRecordLayoutSettings } from '@dip-ledger/contracts';
import { stockRecordLayout } from '@dip-ledger/domain';
import { AuditService } from '../../audit/audit.service.js';
import { RequirePermission, TenantCaller } from '../../auth/decorators.js';
import { parse, type TenantAuth } from '../../common/http.js';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { actorOf, tenantContext } from '../../staff/staff-access.js';
import { readLayout } from './layout.js';

/** RPT-10 (ADR 0027): the columns of the NMDPRA records, a setting of the business. */
@Controller('stock-record-layout')
export class StockRecordController {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission('company.settings.manage')
  async get(@TenantCaller() auth: TenantAuth): Promise<StockRecordLayoutSettings> {
    const layout = await this.db.withTenant(tenantContext(auth), readLayout);
    return layout as StockRecordLayoutSettings;
  }

  @Put()
  @RequirePermission('company.settings.manage')
  set(@TenantCaller() auth: TenantAuth, @Body() body: unknown): Promise<StockRecordLayoutSettings> {
    const input = parse(stockRecordLayoutInput, body);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const before = await readLayout(tx);
      const after = stockRecordLayout(input);
      await tx
        .update(tenants)
        .set({ stockRecordLayout: after, updatedAt: new Date() })
        .where(eq(tenants.id, auth.tenantId));
      await this.audit.record(tx, actorOf(auth), {
        action: 'settings.stock_record_layout',
        entityType: 'tenant',
        entityId: auth.tenantId,
        before: { ...before },
        after: { ...after },
      });
      return after as StockRecordLayoutSettings;
    });
  }
}
