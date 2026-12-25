import { Module } from '@nestjs/common';
import { ShiftsModule } from '../forecourt/shifts/shifts.module.js';
import { OverviewController } from './overview.controller.js';
import { OverviewService } from './overview.service.js';

// RPT: reports across stations. Part A of the web redesign needs the day's overview only; the owner dashboard of
// P1.7 (RPT-01 to RPT-14) extends it.
@Module({
  imports: [ShiftsModule],
  controllers: [OverviewController],
  providers: [OverviewService],
})
export class ReportsModule {}
