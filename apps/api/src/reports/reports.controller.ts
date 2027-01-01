import { Controller, Get, Param, Query, StreamableFile } from '@nestjs/common';
import { reportExportQuery, reportQuery } from '@dip-ledger/contracts';
import { RequirePermission, TenantCaller } from '../auth/decorators.js';
import { parse, type TenantAuth } from '../common/http.js';
import { ReportsService } from './reports.service.js';

/**
 * RPT-12, RPT-14 (P1.7): the Reports list, one report for a station and days, and its Excel or PDF file. Each
 * report names the plan features it needs, and the service checks them with the station scope (storekeepers
 * open stock reports only).
 */
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get()
  @RequirePermission('reports.station.view')
  list(@TenantCaller() auth: TenantAuth) {
    return this.reports.list(auth);
  }

  @Get(':key')
  @RequirePermission('reports.station.view')
  document(@TenantCaller() auth: TenantAuth, @Param('key') key: string, @Query() query: unknown) {
    return this.reports.document(auth, key, parse(reportQuery, query));
  }

  @Get(':key/export')
  @RequirePermission('reports.station.view')
  async export(
    @TenantCaller() auth: TenantAuth,
    @Param('key') key: string,
    @Query() query: unknown,
  ) {
    const file = await this.reports.export(auth, key, parse(reportExportQuery, query));
    return new StreamableFile(file.bytes, {
      type: file.contentType,
      disposition: `attachment; filename="${file.filename}"`,
    });
  }
}
