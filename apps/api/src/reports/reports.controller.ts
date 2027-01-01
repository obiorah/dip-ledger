import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { reportExportQuery, reportQuery } from '@dip-ledger/contracts';
import { RequirePermission, TenantCaller } from '../auth/decorators.js';
import { parse, type TenantAuth } from '../common/http.js';
import { ReportExportsService } from './report-exports.service.js';
import { ReportsService } from './reports.service.js';

/**
 * RPT-12, RPT-14 (P1.7): the Reports list, one report for a station and days, and its Excel or PDF file. Each
 * report names the plan features it needs, and the service checks them with the station scope (storekeepers
 * open stock reports only).
 */
@Controller('reports')
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly exports: ReportExportsService,
  ) {}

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

  /** RPT-12: has the worker make the file, for a report with too many rows to wait for. */
  @Post(':key/exports')
  @RequirePermission('reports.station.view')
  request(@TenantCaller() auth: TenantAuth, @Param('key') key: string, @Body() body: unknown) {
    return this.exports.request(auth, key, parse(reportExportQuery, body));
  }

  /** RPT-12: the page the email links to. Only whoever asked for the file sees it. */
  @Get('exports/:id')
  @RequirePermission('reports.station.view')
  exported(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.exports.status(auth, id);
  }

  /** RPT-12: an address of the file that works for minutes, after the permission is checked again. */
  @Get('exports/:id/file')
  @RequirePermission('reports.station.view')
  exportedFile(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.exports.file(auth, id);
  }
}
