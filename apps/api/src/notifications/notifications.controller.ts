import { Body, Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import { notificationPreferenceInput, notificationsReadInput } from '@dip-ledger/contracts';
import { TenantCaller } from '../auth/decorators.js';
import { parse, type TenantAuth } from '../common/http.js';
import { NotificationsService } from './notifications.service.js';

/** NOT-01, NOT-02: the caller's own inbox and choices. No permission: they are about nobody else. */
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  inbox(@TenantCaller() auth: TenantAuth) {
    return this.notifications.inbox(auth);
  }

  @Post('read')
  @HttpCode(204)
  read(@TenantCaller() auth: TenantAuth, @Body() body: unknown): Promise<void> {
    return this.notifications.markRead(auth, parse(notificationsReadInput, body).ids);
  }

  @Get('preferences')
  preferences(@TenantCaller() auth: TenantAuth) {
    return this.notifications.preferences(auth);
  }

  @Put('preferences')
  @HttpCode(204)
  choose(@TenantCaller() auth: TenantAuth, @Body() body: unknown): Promise<void> {
    return this.notifications.choose(auth, parse(notificationPreferenceInput, body));
  }
}
