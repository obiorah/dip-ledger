import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { privacyAnswerInput, privacyRequestInput } from '@dip-ledger/contracts';
import { parse } from '../common/http.js';
import type { PlatformAdmin } from './admin-log.js';
import { CurrentAdmin, PlatformAdminOnly } from './platform.guard.js';
import { PrivacyRequestsService } from './privacy-requests.service.js';

/** NFR-08. */
@Controller('platform/privacy-requests')
@PlatformAdminOnly()
export class PrivacyRequestsController {
  constructor(private readonly requests: PrivacyRequestsService) {}

  @Get()
  read() {
    return this.requests.read();
  }

  @Post()
  @HttpCode(204)
  add(@CurrentAdmin() admin: PlatformAdmin, @Body() body: unknown) {
    return this.requests.add(admin, parse(privacyRequestInput, body));
  }

  @Post(':id/answer')
  @HttpCode(204)
  answer(
    @CurrentAdmin() admin: PlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.requests.answer(admin, id, parse(privacyAnswerInput, body));
  }
}
