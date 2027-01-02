import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { RequirePermission, TenantCaller } from '../auth/decorators.js';
import type { TenantAuth } from '../common/http.js';
import { BusinessExportService } from './business-export.service.js';

/** NFR-08 (ADR 0029): all records of a business as one file. */
@Controller('business-exports')
export class BusinessExportController {
  constructor(private readonly exports: BusinessExportService) {}

  @Get()
  @RequirePermission('company.settings.manage')
  list(@TenantCaller() auth: TenantAuth) {
    return this.exports.list(auth);
  }

  @Post()
  @HttpCode(202)
  @RequirePermission('company.settings.manage')
  request(@TenantCaller() auth: TenantAuth) {
    return this.exports.request(auth);
  }

  /** A POST, because each one is written in the audit log. */
  @Post(':id/file')
  @HttpCode(200)
  @RequirePermission('company.settings.manage')
  file(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.exports.file(auth, id);
  }
}
