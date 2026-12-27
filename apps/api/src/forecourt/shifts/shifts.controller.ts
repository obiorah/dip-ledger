import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import {
  shiftCorrectionInput,
  shiftReopenInput,
  shiftReportQuery,
  shiftSalesQuery,
  terminalTotalInput,
  varianceDecisionInput,
} from '@dip-ledger/contracts';
import { RequireEntitlement, RequirePermission, TenantCaller } from '../../auth/decorators.js';
import { parse, type TenantAuth } from '../../common/http.js';
import { ShiftApprovalService } from './shift-approval.service.js';
import { ShiftReopeningService } from './shift-reopening.service.js';
import { ShiftReportsService } from './shift-reports.service.js';
import { ShiftSalesService } from './shift-sales.service.js';
import { TerminalTotalsService } from './terminal-totals.service.js';

/** SHF-12: cash variances waiting for approval, in the back office. Station scope is in the service. */
@Controller('shifts/approvals')
export class ShiftsController {
  constructor(private readonly approvals: ShiftApprovalService) {}

  @Get()
  @RequirePermission('shift.variance.approve.tier1')
  @RequireEntitlement('forecourt.shifts')
  list(@TenantCaller() auth: TenantAuth) {
    return this.approvals.list(auth);
  }

  @Post(':declarationId/decision')
  @HttpCode(204)
  @RequirePermission('shift.variance.approve.tier1')
  @RequireEntitlement('forecourt.shifts')
  decide(
    @TenantCaller() auth: TenantAuth,
    @Param('declarationId', ParseUUIDPipe) declarationId: string,
    @Body() body: unknown,
  ): Promise<void> {
    return this.approvals.decide(auth, declarationId, parse(varianceDecisionInput, body));
  }
}

/**
 * SHF-13, SHF-15, SHF-17: a trading day's shift reports, card terminals and corrections. Station scope is in
 * the services.
 */
@Controller('shifts')
export class ShiftReportsController {
  constructor(
    private readonly reports: ShiftReportsService,
    private readonly terminals: TerminalTotalsService,
    private readonly reopenings: ShiftReopeningService,
    private readonly sales: ShiftSalesService,
  ) {}

  @Get('reports')
  @RequirePermission('reports.station.view')
  @RequireEntitlement('forecourt.shifts')
  day(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    const { stationId, tradingDay } = parse(shiftReportQuery, query);
    return this.reports.day(auth, stationId, tradingDay);
  }

  /** SHF-15: one shift's sales, a page at a time; station scope is in the service. */
  @Get(':shiftId/sales')
  @RequirePermission('reports.station.view')
  @RequireEntitlement('forecourt.shifts')
  salesOf(
    @TenantCaller() auth: TenantAuth,
    @Param('shiftId', ParseUUIDPipe) shiftId: string,
    @Query() query: unknown,
  ) {
    return this.sales.list(auth, shiftId, parse(shiftSalesQuery, query));
  }

  @Post('terminal-totals')
  @HttpCode(200)
  @RequirePermission('shift.close')
  @RequireEntitlement('forecourt.shifts')
  enter(@TenantCaller() auth: TenantAuth, @Body() body: unknown): Promise<{ id: string }> {
    return this.terminals.enter(auth, parse(terminalTotalInput, body));
  }

  @Post(':shiftId/reopen')
  @HttpCode(204)
  @RequirePermission('shift.reopen')
  @RequireEntitlement('forecourt.shifts')
  reopen(
    @TenantCaller() auth: TenantAuth,
    @Param('shiftId', ParseUUIDPipe) shiftId: string,
    @Body() body: unknown,
  ): Promise<void> {
    return this.reopenings.reopen(auth, shiftId, parse(shiftReopenInput, body));
  }

  @Post(':shiftId/corrections')
  @HttpCode(204)
  // BR-SHF-12 (ADR 0007 item 10): the owner or the station's manager; the service checks the scope.
  @RequirePermission('shift.close')
  @RequireEntitlement('forecourt.shifts')
  correct(
    @TenantCaller() auth: TenantAuth,
    @Param('shiftId', ParseUUIDPipe) shiftId: string,
    @Body() body: unknown,
  ): Promise<void> {
    return this.reopenings.correct(auth, shiftId, parse(shiftCorrectionInput, body));
  }
}
