import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { licenceStoredInput, licenceUploadInput } from '@dip-ledger/contracts';
import { RequirePermission, TenantCaller } from '../auth/decorators.js';
import { parse, type TenantAuth } from '../common/http.js';
import { LicenceService } from './licence.service.js';

/** ONB-06. Whoever sees the station's setup sees where its verification stands; the owner uploads. */
@Controller('stations/:id/licence')
@RequirePermission('station.setup')
export class LicenceController {
  constructor(private readonly licences: LicenceService) {}

  @Get()
  status(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.licences.status(auth, id);
  }

  @Post('upload')
  @HttpCode(200)
  upload(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.licences.upload(auth, id, parse(licenceUploadInput, body));
  }

  @Post()
  @HttpCode(200)
  stored(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.licences.stored(auth, id, parse(licenceStoredInput, body));
  }
}
