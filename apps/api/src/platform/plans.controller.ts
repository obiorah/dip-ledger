import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import {
  createCouponInput,
  createPlanInput,
  planMoveInput,
  planMovePreviewInput,
  planOrderInput,
  planVersionInput,
  planVersionPreviewInput,
  updatePlanInput,
} from '@dip-ledger/contracts';
import { parse } from '../common/http.js';
import type { PlatformAdmin } from './admin-log.js';
import { PlansService } from './plans.service.js';
import { CurrentAdmin, PlatformAdminOnly } from './platform.guard.js';

/** ADM-05, ADM-10, BIL-09. */
@Controller('platform')
@PlatformAdminOnly()
export class PlansController {
  constructor(private readonly plans: PlansService) {}

  @Get('plans')
  read() {
    return this.plans.read();
  }

  @Post('plans')
  create(@CurrentAdmin() admin: PlatformAdmin, @Body() body: unknown) {
    return this.plans.create(admin, parse(createPlanInput, body));
  }

  @Put('plans/order')
  @HttpCode(204)
  order(@CurrentAdmin() admin: PlatformAdmin, @Body() body: unknown) {
    return this.plans.reorder(admin, parse(planOrderInput, body).ids);
  }

  @Patch('plans/:id')
  @HttpCode(204)
  update(
    @CurrentAdmin() admin: PlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.plans.update(admin, id, parse(updatePlanInput, body));
  }

  /** Who a change reaches, and when. Nothing is saved. */
  @Post('plans/:id/versions/preview')
  @HttpCode(200)
  previewVersion(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.plans.previewVersion(id, parse(planVersionPreviewInput, body));
  }

  @Post('plans/:id/versions')
  @HttpCode(204)
  publish(
    @CurrentAdmin() admin: PlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.plans.publishVersion(admin, id, parse(planVersionInput, body));
  }

  @Post('plan-moves/preview')
  @HttpCode(200)
  previewMove(@Body() body: unknown) {
    return this.plans.previewMove(parse(planMovePreviewInput, body));
  }

  @Post('plan-moves')
  @HttpCode(204)
  move(@CurrentAdmin() admin: PlatformAdmin, @Body() body: unknown) {
    return this.plans.move(admin, parse(planMoveInput, body));
  }

  @Post('coupons')
  @HttpCode(204)
  createCoupon(@CurrentAdmin() admin: PlatformAdmin, @Body() body: unknown) {
    return this.plans.createCoupon(admin, parse(createCouponInput, body));
  }

  @Post('coupons/:id/end')
  @HttpCode(204)
  endCoupon(@CurrentAdmin() admin: PlatformAdmin, @Param('id', ParseUUIDPipe) id: string) {
    return this.plans.endCoupon(admin, id);
  }
}
