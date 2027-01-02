import { Module } from '@nestjs/common';
import { SyncModule } from '../sync/sync.module.js';
import { BarcodeLinksService } from './barcode-links.service.js';
import { GoodsReceiptsService } from './goods-receipts.service.js';
import { MartOfficeController } from './mart-office.controller.js';
import { MartOfficeService } from './mart-office.service.js';
import { MartPromotionsService } from './mart-promotions.service.js';
import { MartStockController } from './mart-stock.controller.js';
import { PurchaseOrderEmailQueue } from './purchase-order-email-queue.js';
import { ReportLogos } from '../reports/report-logo.js';
import { PurchaseOrdersService } from './purchase-orders.service.js';
import { ReceiptEmailQueue } from './receipt-email-queue.js';
import { ReceiptEmailsService } from './receipt-emails.service.js';
import { StockAlertsService } from './stock-alerts.service.js';
import { StockCountsService } from './stock-counts.service.js';
import { StockDrumsService } from './stock-drums.service.js';
import { StockLevelsService } from './stock-levels.service.js';
import { StockTransfersService } from './stock-transfers.service.js';
import { StockWriteOffsService } from './stock-write-offs.service.js';
import { SupplierInvoicesService } from './supplier-invoices.service.js';
import { SuppliersService } from './suppliers.service.js';
import { TillCloseService } from './till-close.service.js';
import { TillReceiptsService } from './till-receipts.service.js';
import { TillReturnsService } from './till-returns.service.js';
import { TillSalesService } from './till-sales.service.js';
import { TillTerminalsService } from './till-terminals.js';

// POS-01 to POS-14: the mart till. Devices make these records; they arrive through /sync/upload. The back
// office sets the till up and decides its differences (MartOfficeController). INV-01 to INV-13: its stock,
// suppliers and purchase orders (MartStockController).
@Module({
  imports: [SyncModule],
  controllers: [MartOfficeController, MartStockController],
  providers: [
    MartOfficeService,
    MartPromotionsService,
    TillSalesService,
    TillReturnsService,
    TillCloseService,
    TillTerminalsService,
    TillReceiptsService,
    BarcodeLinksService,
    ReceiptEmailQueue,
    ReceiptEmailsService,
    SuppliersService,
    PurchaseOrdersService,
    ReportLogos,
    PurchaseOrderEmailQueue,
    GoodsReceiptsService,
    StockLevelsService,
    StockCountsService,
    StockWriteOffsService,
    StockDrumsService,
    StockTransfersService,
    StockAlertsService,
    SupplierInvoicesService,
  ],
})
export class MartModule {}
