import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { shiftReportQuery, terminalTotalInput, varianceDecisionInput } from '@dip-ledger/contracts';
import { RequireEntitlement, RequirePermission, TenantCaller } from '../../auth/decorators.js';
import { parse, type TenantAuth } from '../../common/http.js';
import { ShiftApprovalService } from './shift-approval.service.js';
import { ShiftReportsService } from './shift-reports.service.js';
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

/** SHF-13, SHF-15: a trading day's shift reports and card terminals. Station scope is in the services. */
@Controller('shifts')
export class ShiftReportsController {
  constructor(
    private readonly reports: ShiftReportsService,
    private readonly terminals: TerminalTotalsService,
  ) {}

  @Get('reports')
  @RequirePermission('reports.station.view')
  @RequireEntitlement('forecourt.shifts')
  day(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    const { stationId, tradingDay } = parse(shiftReportQuery, query);
    return this.reports.day(auth, stationId, tradingDay);
  }

  @Post('terminal-totals')
  @HttpCode(204)
  @RequirePermission('shift.close')
  @RequireEntitlement('forecourt.shifts')
  enter(@TenantCaller() auth: TenantAuth, @Body() body: unknown): Promise<void> {
    return this.terminals.enter(auth, parse(terminalTotalInput, body));
  }
}
