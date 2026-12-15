import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { changePinInput, deviceSignInInput } from '@dip-ledger/contracts';
import { parse, type ApiRequest, type TenantAuth } from '../common/http.js';
import { AllowedBeforePinChange, Public, TenantCaller } from '../auth/decorators.js';
import { DeviceService, deviceCredentialFrom } from './device.service.js';

/** PLT-05 / PLT-06: staff on a registered shared device. */
@Controller('device')
export class DeviceController {
  constructor(private readonly devices: DeviceService) {}

  /** The device credential header proves the device; staff number and PIN prove the person. */
  @Public()
  @Post('sign-in')
  @HttpCode(200)
  signIn(@Req() req: ApiRequest, @Body() body: unknown) {
    return this.devices.signIn(
      deviceCredentialFrom(req),
      parse(deviceSignInInput, body),
      req.headers['user-agent'],
    );
  }

  @Post('change-pin')
  @HttpCode(204)
  @AllowedBeforePinChange()
  changePin(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.devices.changePin(auth, parse(changePinInput, body));
  }
}
