import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { changePinInput, deviceSignInInput, registerDeviceInput } from '@dip-ledger/contracts';
import { parse, type ApiRequest, type TenantAuth } from '../common/http.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { AllowedBeforePinChange, Public, TenantCaller } from '../auth/decorators.js';
import { DeviceRegistrationService } from './device-registration.service.js';
import { DeviceService, deviceCredentialFrom } from './device.service.js';

/** DEV-01, PLT-05 / PLT-06: the station app's own calls, as a device and as staff on it. */
@Controller('device')
export class DeviceController {
  constructor(
    private readonly devices: DeviceService,
    private readonly registrations: DeviceRegistrationService,
    private readonly limits: RateLimiter,
  ) {}

  /** DEV-01: the one-time code is the proof; the response carries the device credential, once. */
  @Public()
  @Post('register')
  register(@Req() req: ApiRequest, @Body() body: unknown) {
    const input = parse(registerDeviceInput, body);
    return this.limits.perAddress(
      req,
      'secret',
      () => this.registrations.register(input),
      () => true,
    );
  }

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
