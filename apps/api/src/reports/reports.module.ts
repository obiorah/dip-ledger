import { Module } from '@nestjs/common';
import { ShiftsModule } from '../forecourt/shifts/shifts.module.js';
import { DailySummaryController } from './daily-summary.controller.js';
import { StockRecordController } from './nmdpra/stock-record.controller.js';
import { OverviewController } from './overview.controller.js';
import { OverviewService } from './overview.service.js';
import { ReportExportQueue } from './report-export-queue.js';
import { ReportExportsService } from './report-exports.service.js';
import { REPORT_PROVIDERS } from './report-providers.js';
import { ReportRegistry } from './report-registry.js';
import { ReportsController } from './reports.controller.js';

// RPT: reports across stations. The overview serves Home and Shifts; ReportsService is the frame every report of
// the Reports list shares (P1.7). A new report joins REPORT_PROVIDERS (report-providers.ts).
@Module({
  imports: [ShiftsModule],
  controllers: [
    DailySummaryController,
    OverviewController,
    ReportsController,
    StockRecordController,
  ],
  providers: [...REPORT_PROVIDERS, ReportExportQueue, ReportExportsService],
  exports: [ReportRegistry, OverviewService],
})
export class ReportsModule {}
