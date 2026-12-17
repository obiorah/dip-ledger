import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { createDeviceRegistrationInput } from '@dip-ledger/contracts';
import { parse, type TenantAuth } from '../common/http.js';
import { RequirePermission, TenantCaller } from '../auth/decorators.js';
import { DeviceRegistrationService } from './device-registration.service.js';

const uuid = new ParseUUIDPipe({ version: '4' });

/** DEV-01 and DEV-S4: the back office's side of devices. Station scope is checked in the service. */
@Controller('devices')
export class DevicesController {
  constructor(private readonly registrations: DeviceRegistrationService) {}

  @Get()
  @RequirePermission('device.register')
  list(@TenantCaller() auth: TenantAuth) {
    return this.registrations.list(auth);
  }

  @Post('registration-codes')
  @RequirePermission('device.register')
  createCode(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.registrations.createCode(auth, parse(createDeviceRegistrationInput, body));
  }

  @Post(':id/revoke')
  @HttpCode(204)
  @RequirePermission('device.revoke')
  revoke(@TenantCaller() auth: TenantAuth, @Param('id', uuid) id: string) {
    return this.registrations.revoke(auth, id);
  }
}
