import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { dismissSetupStepInput } from '@dip-ledger/contracts';
import { RequirePermission, TenantCaller } from '../auth/decorators.js';
import { parse, type TenantAuth } from '../common/http.js';
import { SetupProgressService } from './setup-progress.service.js';

// ONB-03, ONB-04. The steps themselves save through the usual endpoints (stations, prices, staff, …).
@Controller('setup')
export class SetupProgressController {
  constructor(private readonly setup: SetupProgressService) {}

  @Get('progress')
  @RequirePermission('company.settings.manage')
  progress(@TenantCaller() auth: TenantAuth) {
    return this.setup.progress(auth);
  }

  @Post('dismiss')
  @HttpCode(200)
  @RequirePermission('company.settings.manage')
  dismiss(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.setup.dismiss(auth, parse(dismissSetupStepInput, body));
  }
}
