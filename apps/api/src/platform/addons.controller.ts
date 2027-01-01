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
  addonVersionInput,
  addonVersionPreviewInput,
  aiCapInput,
  aiCapPreviewInput,
  createAddonInput,
  planOrderInput,
  updatePlanInput,
} from '@dip-ledger/contracts';
import { parse } from '../common/http.js';
import { PlatformAddonsService } from './addons.service.js';
import type { PlatformAdmin } from './admin-log.js';
import { CurrentAdmin, PlatformAdminOnly } from './platform.guard.js';

/** BIL-13, ADM-05, ADM-12. */
@Controller('platform')
@PlatformAdminOnly()
export class PlatformAddonsController {
  constructor(private readonly addons: PlatformAddonsService) {}

  @Get('addons')
  read() {
    return this.addons.read();
  }

  @Post('addons')
  create(@CurrentAdmin() admin: PlatformAdmin, @Body() body: unknown) {
    return this.addons.create(admin, parse(createAddonInput, body));
  }

  @Put('addons/order')
  @HttpCode(204)
  order(@CurrentAdmin() admin: PlatformAdmin, @Body() body: unknown) {
    return this.addons.reorder(admin, parse(planOrderInput, body).ids);
  }

  @Patch('addons/:id')
  @HttpCode(204)
  update(
    @CurrentAdmin() admin: PlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.addons.update(admin, id, parse(updatePlanInput, body));
  }

  @Post('addons/:id/versions/preview')
  @HttpCode(200)
  previewVersion(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.addons.previewVersion(id, parse(addonVersionPreviewInput, body));
  }

  @Post('addons/:id/versions')
  @HttpCode(204)
  publish(
    @CurrentAdmin() admin: PlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.addons.publishVersion(admin, id, parse(addonVersionInput, body));
  }

  @Post('ai-cap/preview')
  @HttpCode(200)
  previewAiCap(@Body() body: unknown) {
    return this.addons.previewAiCap(parse(aiCapPreviewInput, body));
  }

  @Post('ai-cap')
  @HttpCode(204)
  setAiCap(@CurrentAdmin() admin: PlatformAdmin, @Body() body: unknown) {
    return this.addons.setAiCap(admin, parse(aiCapInput, body));
  }
}
