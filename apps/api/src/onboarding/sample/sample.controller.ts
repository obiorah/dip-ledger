import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import type { OpenSample, SampleState } from '@dip-ledger/contracts';
import { RequirePermission, TenantCaller } from '../../auth/decorators.js';
import type { TenantAuth } from '../../common/http.js';
import { SampleService } from './sample.service.js';

// ONB-05 (ADR 0034). For the owner only: the service checks the role, as there is no permission of its own for it.
@Controller('sample')
export class SampleController {
  constructor(private readonly samples: SampleService) {}

  @Get()
  @RequirePermission('company.settings.manage')
  state(@TenantCaller() auth: TenantAuth): Promise<SampleState> {
    return this.samples.state(auth);
  }

  /** The business to open next. */
  @Post()
  @RequirePermission('company.settings.manage')
  load(@TenantCaller() auth: TenantAuth): Promise<OpenSample> {
    return this.samples.load(auth);
  }

  /** The business to go back to. */
  @Post('removal')
  @HttpCode(200)
  @RequirePermission('company.settings.manage')
  remove(@TenantCaller() auth: TenantAuth): Promise<{ tenantId: string }> {
    return this.samples.remove(auth);
  }
}
