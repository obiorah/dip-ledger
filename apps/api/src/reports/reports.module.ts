import { Module } from '@nestjs/common';
import { ShiftsModule } from '../forecourt/shifts/shifts.module.js';
import { OverviewController } from './overview.controller.js';
import { OverviewService } from './overview.service.js';
import { PaymentMixReport } from './payment-mix.report.js';
import { ReportRegistry } from './report-registry.js';
import { ReportsController } from './reports.controller.js';
import { ReportsService } from './reports.service.js';

// RPT: reports across stations. The overview serves Home and Shifts; ReportsService is the frame every report of
// the Reports list shares (P1.7). A module with reports of its own imports this one and registers them with
// ReportRegistry.
@Module({
  imports: [ShiftsModule],
  controllers: [OverviewController, ReportsController],
  providers: [OverviewService, ReportRegistry, ReportsService, PaymentMixReport],
  exports: [ReportRegistry, OverviewService],
})
export class ReportsModule {}
