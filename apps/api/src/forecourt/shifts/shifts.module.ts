import { Module } from '@nestjs/common';
import { SyncModule } from '../../sync/sync.module.js';
import { FuelSalesService } from './fuel-sales.service.js';
import { ShiftApprovalService } from './shift-approval.service.js';
import { ShiftClosingService } from './shift-closing.service.js';
import { ShiftOpeningService } from './shift-opening.service.js';
import { ShiftReadingsService } from './shift-readings.service.js';
import { ShiftReopeningService } from './shift-reopening.service.js';
import { ShiftReportsService } from './shift-reports.service.js';
import { ShiftSalesService } from './shift-sales.service.js';
import { ShiftReportsController, ShiftsController } from './shifts.controller.js';
import { TerminalTotalsService } from './terminal-totals.service.js';

// SHF-01 to SHF-17: shifts and fuel sales. Devices make these records; they arrive through
// /sync/upload. Variances are also decided in the back office, and closed shifts are corrected there.
@Module({
  imports: [SyncModule],
  controllers: [ShiftsController, ShiftReportsController],
  providers: [
    ShiftOpeningService,
    FuelSalesService,
    ShiftReadingsService,
    ShiftClosingService,
    ShiftApprovalService,
    TerminalTotalsService,
    ShiftReportsService,
    ShiftReopeningService,
    ShiftSalesService,
  ],
  // RPT-01: the overview reads closed shifts through the shift reports, so the two agree.
  exports: [ShiftReportsService],
})
export class ShiftsModule {}
