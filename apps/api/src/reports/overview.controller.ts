import { Controller, Get, Query } from '@nestjs/common';
import { overviewQuery } from '@dip-ledger/contracts';
import { RequireEntitlement, RequirePermission, TenantCaller } from '../auth/decorators.js';
import { parse, type TenantAuth } from '../common/http.js';
import { OverviewService } from './overview.service.js';

/** RPT-01, RPT-14: a trading day across the caller's stations, for Home and Shifts. Station scope is in the service. */
@Controller('overview')
export class OverviewController {
  constructor(private readonly overview: OverviewService) {}

  @Get()
  @RequirePermission('reports.station.view')
  @RequireEntitlement('forecourt.shifts')
  day(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.overview.day(auth, parse(overviewQuery, query).tradingDay);
  }
}
