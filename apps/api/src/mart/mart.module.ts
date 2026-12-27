import { Module } from '@nestjs/common';
import { SyncModule } from '../sync/sync.module.js';
import { BarcodeLinksService } from './barcode-links.service.js';
import { MartOfficeController } from './mart-office.controller.js';
import { MartOfficeService } from './mart-office.service.js';
import { MartPromotionsService } from './mart-promotions.service.js';
import { ReceiptEmailQueue } from './receipt-email-queue.js';
import { ReceiptEmailsService } from './receipt-emails.service.js';
import { TillCloseService } from './till-close.service.js';
import { TillReceiptsService } from './till-receipts.service.js';
import { TillReturnsService } from './till-returns.service.js';
import { TillSalesService } from './till-sales.service.js';

// POS-01 to POS-14: the mart till. Devices make these records; they arrive through /sync/upload. The back
// office sets the till up and decides its differences (MartOfficeController).
@Module({
  imports: [SyncModule],
  controllers: [MartOfficeController],
  providers: [
    MartOfficeService,
    MartPromotionsService,
    TillSalesService,
    TillReturnsService,
    TillCloseService,
    TillReceiptsService,
    BarcodeLinksService,
    ReceiptEmailQueue,
    ReceiptEmailsService,
  ],
})
export class MartModule {}
