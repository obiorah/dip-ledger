import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import {
  deliveryClaimDecisionInput,
  deliveryCostInput,
  deliveryListQuery,
} from '@dip-ledger/contracts';
import { RequireEntitlement, RequirePermission, TenantCaller } from '../../auth/decorators.js';
import { parse, type TenantAuth } from '../../common/http.js';
import { DeliveriesService } from './deliveries.service.js';

/**
 * WET-03 to WET-06, WET-11: deliveries in the back office. Devices record them through /sync/upload; here
 * they are listed, costs are completed and claims are decided. Station scope is in the service.
 */
@Controller('deliveries')
export class DeliveriesController {
  constructor(private readonly deliveries: DeliveriesService) {}

  @Get()
  @RequirePermission('reports.station.view')
  @RequireEntitlement('forecourt.shifts')
  list(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.deliveries.list(auth, parse(deliveryListQuery, query));
  }

  /** WET-06: TODO(PRD-GAP) default (CTO, 26 Dec 2026): later costs need supplier.manage, on the web. */
  @Post(':deliveryId/costs')
  @HttpCode(204)
  @RequirePermission('supplier.manage')
  @RequireEntitlement('forecourt.shifts')
  enterCost(
    @TenantCaller() auth: TenantAuth,
    @Param('deliveryId', ParseUUIDPipe) deliveryId: string,
    @Body() body: unknown,
  ): Promise<void> {
    return this.deliveries.enterCost(auth, deliveryId, parse(deliveryCostInput, body));
  }

  /** WET-04: TODO(PRD-GAP) default (CTO, 26 Dec 2026): settled or written off with supplier.manage. */
  @Post('claims/:claimId/decision')
  @HttpCode(204)
  @RequirePermission('supplier.manage')
  @RequireEntitlement('forecourt.shifts')
  decideClaim(
    @TenantCaller() auth: TenantAuth,
    @Param('claimId', ParseUUIDPipe) claimId: string,
    @Body() body: unknown,
  ): Promise<void> {
    return this.deliveries.decideClaim(auth, claimId, parse(deliveryClaimDecisionInput, body));
  }
}
