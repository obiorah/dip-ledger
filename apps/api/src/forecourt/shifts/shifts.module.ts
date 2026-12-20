import { Module } from '@nestjs/common';
import { SyncModule } from '../../sync/sync.module.js';
import { FuelSalesService } from './fuel-sales.service.js';
import { ShiftApprovalService } from './shift-approval.service.js';
import { ShiftClosingService } from './shift-closing.service.js';
import { ShiftOpeningService } from './shift-opening.service.js';
import { ShiftReadingsService } from './shift-readings.service.js';
import { ShiftsController } from './shifts.controller.js';

// SHF-01 to SHF-17: shifts and fuel sales. Devices make these records; they arrive through
// /sync/upload. Variances are also decided in the back office.
@Module({
  imports: [SyncModule],
  controllers: [ShiftsController],
  providers: [
    ShiftOpeningService,
    FuelSalesService,
    ShiftReadingsService,
    ShiftClosingService,
    ShiftApprovalService,
  ],
})
export class ShiftsModule {}
