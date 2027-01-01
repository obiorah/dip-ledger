import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import {
  toleranceInput,
  wetStockDayQuery,
  wetStockTodayQuery,
  wetStockTrendQuery,
} from '@dip-ledger/contracts';
import { RequireEntitlement, RequirePermission, TenantCaller } from '../../auth/decorators.js';
import { parse, type TenantAuth } from '../../common/http.js';
import { ReconciliationService } from './reconciliation.service.js';
import { TolerancesService } from './tolerances.service.js';

/** WET-07 to WET-09: the daily reconciliation of a station's tanks, and the tolerances it is judged by. */
@Controller('wet-stock')
export class WetStockController {
  constructor(
    private readonly reconciliation: ReconciliationService,
    private readonly tolerances: TolerancesService,
  ) {}

  /** WET-07, WET-08: litres only, so a stock-only grant sees it. Station scope is in the service. */
  @Get('reconciliation')
  @RequirePermission('reports.station.view')
  @RequireEntitlement('forecourt.shifts')
  day(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.reconciliation.day(auth, parse(wetStockDayQuery, query));
  }

  /** WET-07, WET-08 on Home: every station the caller sees, at once. */
  @Get('today')
  @RequirePermission('reports.station.view')
  @RequireEntitlement('forecourt.shifts')
  today(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.reconciliation.today(auth, parse(wetStockTodayQuery, query));
  }

  /** WET-12: the 30-day loss and gain trend of each tank. Litres only, as the day above. */
  @Get('trend')
  @RequirePermission('reports.station.view')
  @RequireEntitlement('forecourt.shifts')
  trend(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.reconciliation.trend(auth, parse(wetStockTrendQuery, query));
  }

  /** WET-09: TODO(PRD-GAP) default (CTO, 26 Dec 2026): tolerances are set with company.settings.manage. */
  @Get('tolerances')
  @RequirePermission('company.settings.manage')
  @RequireEntitlement('forecourt.shifts')
  listTolerances(@TenantCaller() auth: TenantAuth) {
    return this.tolerances.list(auth);
  }

  @Post('tolerances')
  @HttpCode(204)
  @RequirePermission('company.settings.manage')
  @RequireEntitlement('forecourt.shifts')
  setTolerance(@TenantCaller() auth: TenantAuth, @Body() body: unknown): Promise<void> {
    return this.tolerances.set(auth, parse(toleranceInput, body));
  }
}
