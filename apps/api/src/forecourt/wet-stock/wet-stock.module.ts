import { Module } from '@nestjs/common';
import { SyncModule } from '../../sync/sync.module.js';
import { DipsService } from './dips.service.js';

// WET-01 to WET-13 (P1.4): tanks, dips, deliveries and transfers. Devices make these records; they arrive
// through /sync/upload and go through the same services as the back office.
@Module({
  imports: [SyncModule],
  providers: [DipsService],
  exports: [DipsService],
})
export class WetStockModule {}
