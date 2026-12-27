import { Module } from '@nestjs/common';
import { SyncModule } from '../../sync/sync.module.js';
import { DeliveriesController } from './deliveries.controller.js';
import { DeliveriesService } from './deliveries.service.js';
import { DipsService } from './dips.service.js';
import { TransferTargetsService } from './transfer-targets.service.js';
import { TransfersController } from './transfers.controller.js';
import { TransfersService } from './transfers.service.js';

// WET-01 to WET-13 (P1.4): tanks, dips, deliveries and transfers. Devices make these records; they arrive
// through /sync/upload and go through the same services as the back office.
@Module({
  imports: [SyncModule],
  controllers: [DeliveriesController, TransfersController],
  providers: [DipsService, DeliveriesService, TransfersService, TransferTargetsService],
  exports: [DipsService],
})
export class WetStockModule {}
