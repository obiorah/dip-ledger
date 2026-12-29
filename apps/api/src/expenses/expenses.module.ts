import { Module } from '@nestjs/common';
import { SyncModule } from '../sync/sync.module.js';
import { ExpensesController } from './expenses.controller.js';
import { ExpensesOfficeService } from './expenses-office.service.js';
import { ExpensesService } from './expenses.service.js';

// EXP1-01 to EXP1-06 (P1.6): expenses. Devices make them; they arrive through /sync/upload and go through
// the same service as the back office.
@Module({
  imports: [SyncModule],
  controllers: [ExpensesController],
  providers: [ExpensesService, ExpensesOfficeService],
  exports: [ExpensesService],
})
export class ExpensesModule {}
