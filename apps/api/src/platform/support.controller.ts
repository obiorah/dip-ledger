import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
} from '@nestjs/common';
import { supportGrantInput, supportPageInput } from '@dip-ledger/contracts';
import { Public, RequirePermission, TenantCaller } from '../auth/decorators.js';
import { parse, type ApiResponse, type TenantAuth } from '../common/http.js';
import type { PlatformAdmin } from './admin-log.js';
import { CurrentAdmin, PlatformAdminOnly } from './platform.guard.js';
import { supportCookie } from './support-access.js';
import { SupportService } from './support.service.js';

/** ADM-06, for the owner: who may look in, and until when. */
@Controller('support')
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Get('grants')
  @RequirePermission('company.settings.manage')
  overview(@TenantCaller() auth: TenantAuth) {
    return this.support.overview(auth);
  }

  @Post('grants')
  @HttpCode(204)
  @RequirePermission('company.settings.manage')
  grant(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.support.grant(auth, parse(supportGrantInput, body));
  }

  @Post('grants/:id/end')
  @HttpCode(204)
  @RequirePermission('company.settings.manage')
  end(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.support.end(auth, id);
  }

  /** The back office says which page support opened. What was read on it is logged by SupportAccess. */
  @Post('page-views')
  @HttpCode(204)
  pageViewed(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    if (!auth.support) throw new ForbiddenException('Only for support access');
    return this.support.pageViewed(auth, parse(supportPageInput, body).page);
  }

  /** Forgets the business in this browser. It must work after the access has ended too. */
  @Post('leave')
  @HttpCode(204)
  @Public()
  leave(@Res({ passthrough: true }) response: ApiResponse) {
    response.setHeader('set-cookie', supportCookie(null));
  }
}

/** ADM-06, for an admin. */
@Controller('platform/tenants/:id/support')
@PlatformAdminOnly()
export class PlatformSupportController {
  constructor(private readonly support: SupportService) {}

  @Post()
  async open(
    @CurrentAdmin() admin: PlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) response: ApiResponse,
  ): Promise<{ url: string }> {
    await this.support.open(admin, id);
    response.setHeader('set-cookie', supportCookie(id));
    return { url: process.env.APP_URL ?? '' };
  }
}
