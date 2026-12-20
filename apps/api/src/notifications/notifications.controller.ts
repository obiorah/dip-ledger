import { Body, Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import {
  notificationPreferenceInput,
  notificationsReadInput,
  pushOffInput,
  pushTokenInput,
  type PushSettings,
} from '@dip-ledger/contracts';
import { TenantCaller } from '../auth/decorators.js';
import { parse, type TenantAuth } from '../common/http.js';
import { NotificationsService } from './notifications.service.js';
import { vapidKeys } from './push.service.js';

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

  /** The same for everyone: a browser subscribes with this key, which is public. */
  @Get('push')
  pushSettings(): PushSettings {
    return { vapidPublicKey: vapidKeys()?.publicKey ?? null };
  }

  /** NOT-07: push messages come to this browser or device from now on, for the caller only. */
  @Post('push')
  @HttpCode(204)
  pushOn(@TenantCaller() auth: TenantAuth, @Body() body: unknown): Promise<void> {
    return this.notifications.pushOn(auth, parse(pushTokenInput, body));
  }

  @Post('push/off')
  @HttpCode(204)
  pushOff(@TenantCaller() auth: TenantAuth, @Body() body: unknown): Promise<void> {
    return this.notifications.pushOff(auth, parse(pushOffInput, body).endpoint);
  }
}
