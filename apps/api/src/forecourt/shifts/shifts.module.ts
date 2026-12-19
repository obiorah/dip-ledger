import { Module } from '@nestjs/common';
import { SyncModule } from '../../sync/sync.module.js';
import { FuelSalesService } from './fuel-sales.service.js';
import { ShiftOpeningService } from './shift-opening.service.js';

// SHF-01 to SHF-17: shifts and fuel sales. Devices make these records; they arrive through /sync/upload.
@Module({
  imports: [SyncModule],
  providers: [ShiftOpeningService, FuelSalesService],
})
export class ShiftsModule {}
