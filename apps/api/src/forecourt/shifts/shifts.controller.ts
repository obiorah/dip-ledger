import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { varianceDecisionInput } from '@dip-ledger/contracts';
import { RequireEntitlement, RequirePermission, TenantCaller } from '../../auth/decorators.js';
import { parse, type TenantAuth } from '../../common/http.js';
import { ShiftApprovalService } from './shift-approval.service.js';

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
