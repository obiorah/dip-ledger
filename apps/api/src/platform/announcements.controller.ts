import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { announcementInput } from '@dip-ledger/contracts';
import { TenantCaller } from '../auth/decorators.js';
import { parse, type TenantAuth } from '../common/http.js';
import type { PlatformAdmin } from './admin-log.js';
import { AnnouncementsService } from './announcements.service.js';
import { MetricsService } from './metrics.service.js';
import { CurrentAdmin, PlatformAdminOnly } from './platform.guard.js';

/** ADM-08: for everyone signed in to a business. */
@Controller('announcements')
export class AnnouncementsController {
  constructor(private readonly announcements: AnnouncementsService) {}

  @Get()
  shown(@TenantCaller() auth: TenantAuth) {
    return this.announcements.shown(auth);
  }
}

/** ADM-07, ADM-08. */
@Controller('platform')
@PlatformAdminOnly()
export class PlatformAnnouncementsController {
  constructor(
    private readonly announcements: AnnouncementsService,
    private readonly metrics: MetricsService,
  ) {}

  @Get('metrics')
  readMetrics() {
    return this.metrics.read();
  }

  @Get('announcements')
  read() {
    return this.announcements.read();
  }

  @Post('announcements')
  @HttpCode(204)
  publish(@CurrentAdmin() admin: PlatformAdmin, @Body() body: unknown) {
    return this.announcements.publish(admin, parse(announcementInput, body));
  }

  @Post('announcements/:id/stop')
  @HttpCode(204)
  stop(@CurrentAdmin() admin: PlatformAdmin, @Param('id', ParseUUIDPipe) id: string) {
    return this.announcements.stop(admin, id);
  }
}
