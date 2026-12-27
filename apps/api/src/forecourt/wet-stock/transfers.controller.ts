import { Controller, Get, Query } from '@nestjs/common';
import { transferTargetsQuery } from '@dip-ledger/contracts';
import { RequireEntitlement, RequirePermission, TenantCaller } from '../../auth/decorators.js';
import { parse, type TenantAuth } from '../../common/http.js';
import { TransferTargetsService } from './transfer-targets.service.js';

/** WET-13: devices record transfers through /sync/upload; here a sending device reads where they can go. */
@Controller('transfers')
export class TransfersController {
  constructor(private readonly targets: TransferTargetsService) {}

  @Get('targets')
  @RequirePermission('delivery.receive')
  @RequireEntitlement('forecourt.shifts')
  list(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.targets.list(auth, parse(transferTargetsQuery, query).stationId);
  }
}
