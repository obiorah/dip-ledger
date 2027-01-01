import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  StreamableFile,
} from '@nestjs/common';
import {
  goodsReceiptDecisionInput,
  goodsReceiptInput,
  goodsReceiptQuery,
  goodsReceiptReverseInput,
  purchaseOrderCancelInput,
  purchaseOrderInput,
  purchaseOrderQuery,
  purchaseOrderSendInput,
  stationQuery,
  stockAdjustmentLimitInput,
  stockAlertSettingsInput,
  stockCountCancelInput,
  stockCountDecisionInput,
  stockCountEntriesInput,
  stockCountQuery,
  stockCountStartInput,
  stockValuationQuery,
  supplierArchiveInput,
  supplierInput,
  supplierInvoiceInput,
  supplierListQuery,
  supplierMoneyReasonInput,
  supplierPaymentInput,
  stockWriteOffDecisionInput,
  stockWriteOffInput,
  stockWriteOffQuery,
  stockTransferArrivalInput,
  stockTransferTakeBackInput,
  stockTransferInput,
  stockTransferQuery,
} from '@dip-ledger/contracts';
import {
  RequireEntitlement,
  RequireCompanyPermission,
  RequirePermission,
  TenantCaller,
} from '../auth/decorators.js';
import { parse, type TenantAuth } from '../common/http.js';
import { GoodsReceiptsService } from './goods-receipts.service.js';
import { StockAlertsService } from './stock-alerts.service.js';
import { PurchaseOrdersService } from './purchase-orders.service.js';
import { StockCountsService } from './stock-counts.service.js';
import { StockLevelsService } from './stock-levels.service.js';
import { StockTransfersService } from './stock-transfers.service.js';
import { StockWriteOffsService } from './stock-write-offs.service.js';
import { SupplierInvoicesService } from './supplier-invoices.service.js';
import { SuppliersService } from './suppliers.service.js';

/**
 * INV-02, INV-11: suppliers and purchase orders in the back office. INV-03, INV-04: goods received and
 * their approval. INV-01: stock on hand. INV-05, INV-06: stock counts. INV-07: write-offs, and the station's
 * adjustment limit. INV-10: transfers between stations. INV-08, INV-09: the reorder list and stock near expiry.
 * INV-12: supplier invoices, payments and the statement. Station scope is in the services.
 */
@Controller('mart')
export class MartStockController {
  constructor(
    private readonly suppliers: SuppliersService,
    private readonly orders: PurchaseOrdersService,
    private readonly receipts: GoodsReceiptsService,
    private readonly stock: StockLevelsService,
    private readonly counts: StockCountsService,
    private readonly writeOffs: StockWriteOffsService,
    private readonly transfers: StockTransfersService,
    private readonly alerts: StockAlertsService,
    private readonly supplierMoney: SupplierInvoicesService,
  ) {}

  /** Whoever may order sees the suppliers; bank details and terms only with supplier.manage. */
  @Get('suppliers')
  @RequirePermission('purchase.order.create')
  @RequireEntitlement('mart.pos')
  listSuppliers(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.suppliers.list(auth, parse(supplierListQuery, query).archived === 'true');
  }

  /** INV-12, INV-S6: what is owed to every supplier, with its ageing. */
  @Get('supplier-balances')
  @RequireCompanyPermission('supplier.manage')
  @RequireEntitlement('mart.pos')
  supplierBalances(@TenantCaller() auth: TenantAuth) {
    return this.supplierMoney.balances(auth, new Date());
  }

  /** INV-12: the supplier's invoices, payments, running balance and ageing. */
  @Get('suppliers/:id/statement')
  @RequireCompanyPermission('supplier.manage')
  @RequireEntitlement('mart.pos')
  supplierStatement(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.supplierMoney.statement(auth, id, new Date());
  }

  /** INV-12: the supplier's goods in stock that no invoice covers yet. */
  @Get('suppliers/:id/receipts-to-invoice')
  @RequireCompanyPermission('supplier.manage')
  @RequireEntitlement('mart.pos')
  receiptsToInvoice(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.supplierMoney.receiptsToInvoice(auth, id);
  }

  @Post('suppliers/:id/invoices')
  @HttpCode(200)
  @RequireCompanyPermission('supplier.manage')
  @RequireEntitlement('mart.pos')
  recordSupplierInvoice(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.supplierMoney.recordInvoice(auth, id, parse(supplierInvoiceInput, body));
  }

  @Post('suppliers/:id/payments')
  @HttpCode(200)
  @RequireCompanyPermission('supplier.manage')
  @RequireEntitlement('mart.pos')
  recordSupplierPayment(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.supplierMoney.recordPayment(auth, id, parse(supplierPaymentInput, body));
  }

  @Post('supplier-invoices/:id/void')
  @HttpCode(200)
  @RequireCompanyPermission('supplier.manage')
  @RequireEntitlement('mart.pos')
  voidSupplierInvoice(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.supplierMoney.voidInvoice(auth, id, parse(supplierMoneyReasonInput, body).reason);
  }

  @Post('supplier-payments/:id/reverse')
  @HttpCode(200)
  @RequireCompanyPermission('supplier.manage')
  @RequireEntitlement('mart.pos')
  reverseSupplierPayment(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.supplierMoney.reversePayment(
      auth,
      id,
      parse(supplierMoneyReasonInput, body).reason,
    );
  }

  /** INV-11: what the supplier charged, from goods in stock. */
  @Get('suppliers/:id/prices')
  @RequireCompanyPermission('supplier.manage')
  @RequireEntitlement('mart.pos')
  supplierPrices(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.stock.prices(auth, id);
  }

  @Post('suppliers')
  @RequireCompanyPermission('supplier.manage')
  @RequireEntitlement('mart.pos')
  createSupplier(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.suppliers.create(auth, parse(supplierInput, body));
  }

  @Put('suppliers/:id')
  @RequireCompanyPermission('supplier.manage')
  @RequireEntitlement('mart.pos')
  updateSupplier(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.suppliers.update(auth, id, parse(supplierInput, body));
  }

  @Post('suppliers/:id/archive')
  @HttpCode(200)
  @RequireCompanyPermission('supplier.manage')
  @RequireEntitlement('mart.pos')
  archiveSupplier(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.suppliers.setArchived(auth, id, parse(supplierArchiveInput, body).archived);
  }

  @Get('stock-items')
  @RequirePermission('purchase.order.create')
  @RequireEntitlement('mart.pos')
  stockItems(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.orders.items(auth, parse(stationQuery, query).stationId);
  }

  @Get('purchase-orders')
  @RequirePermission('purchase.order.create')
  @RequireEntitlement('mart.pos')
  listOrders(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    const { stationId, status } = parse(purchaseOrderQuery, query);
    return this.orders.list(auth, stationId, status);
  }

  @Post('purchase-orders')
  @RequirePermission('purchase.order.create')
  @RequireEntitlement('mart.pos')
  createOrder(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.orders.create(auth, parse(purchaseOrderInput, body));
  }

  @Get('purchase-orders/:id')
  @RequirePermission('purchase.order.create')
  @RequireEntitlement('mart.pos')
  order(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.orders.get(auth, id);
  }

  @Get('purchase-orders/:id/pdf')
  @RequirePermission('purchase.order.create')
  @RequireEntitlement('mart.pos')
  async orderPdf(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    const { filename, bytes } = await this.orders.pdf(auth, id);
    return new StreamableFile(bytes, {
      type: 'application/pdf',
      disposition: `inline; filename="${filename}"`,
    });
  }

  @Post('purchase-orders/:id/send')
  @HttpCode(200)
  @RequirePermission('purchase.order.create')
  @RequireEntitlement('mart.pos')
  sendOrder(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.orders.send(auth, id, parse(purchaseOrderSendInput, body).email);
  }

  @Post('purchase-orders/:id/cancel')
  @HttpCode(200)
  @RequirePermission('purchase.order.create')
  @RequireEntitlement('mart.pos')
  cancelOrder(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.orders.cancel(auth, id, parse(purchaseOrderCancelInput, body).reason);
  }

  /** INV-01, BR-MRT-01: stock on hand from the ledger; the average cost only with supplier.manage. */
  @Get('stock')
  @RequirePermission('purchase.order.create')
  @RequireEntitlement('mart.pos')
  stockLevels(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.stock.levels(auth, parse(stationQuery, query).stationId);
  }

  /** INV-13: the station's stock valuation at the end of a past trading day, or now. Costs: supplier.manage. */
  @Get('valuation')
  @RequirePermission('supplier.manage')
  @RequireEntitlement('mart.pos')
  valuation(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.stock.valuation(auth, parse(stockValuationQuery, query), new Date());
  }

  /** INV-01: an item's stock-ledger entries at the station, with the running stock on hand. */
  @Get('stock/:productId/movements')
  @RequirePermission('purchase.order.create')
  @RequireEntitlement('mart.pos')
  stockMovements(
    @TenantCaller() auth: TenantAuth,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Query() query: unknown,
  ) {
    return this.stock.movements(auth, productId, parse(stationQuery, query).stationId);
  }

  @Get('goods-receipts')
  @RequirePermission('goods.receive')
  @RequireEntitlement('mart.pos')
  listReceipts(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    const { stationId, status, limit } = parse(goodsReceiptQuery, query);
    return this.receipts.list(auth, stationId, status, limit);
  }

  @Get('goods-receipts/recent')
  @RequirePermission('goods.receive')
  @RequireEntitlement('mart.pos')
  recentReceipts(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.receipts.recent(auth, parse(stationQuery, query).stationId);
  }

  @Get('goods-receipts/to-approve')
  @RequirePermission('stock.adjustment.approve')
  @RequireEntitlement('mart.pos')
  receiptsToApprove(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.receipts.toApprove(auth, parse(stationQuery, query).stationId);
  }

  @Get('goods-receipts/:id')
  @RequirePermission('goods.receive')
  @RequireEntitlement('mart.pos')
  receipt(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.receipts.get(auth, id);
  }

  @Post('goods-receipts')
  @RequirePermission('goods.receive')
  @RequireEntitlement('mart.pos')
  receive(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.receipts.create(auth, parse(goodsReceiptInput, body));
  }

  @Post('goods-receipts/:id/decide')
  @HttpCode(200)
  @RequirePermission('stock.adjustment.approve')
  @RequireEntitlement('mart.pos')
  decideReceipt(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.receipts.decide(auth, id, parse(goodsReceiptDecisionInput, body));
  }

  @Post('goods-receipts/:id/reverse')
  @HttpCode(200)
  @RequirePermission('stock.adjustment.approve')
  @RequireEntitlement('mart.pos')
  reverseReceipt(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.receipts.reverse(auth, id, parse(goodsReceiptReverseInput, body).reason);
  }

  @Get('stock-counts')
  @RequirePermission('stock.count')
  @RequireEntitlement('mart.pos')
  listCounts(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    const { stationId, status } = parse(stockCountQuery, query);
    return this.counts.list(auth, stationId, status);
  }

  @Get('stock-counts/categories')
  @RequirePermission('stock.count')
  @RequireEntitlement('mart.pos')
  countCategories(@TenantCaller() auth: TenantAuth) {
    return this.counts.categories(auth);
  }

  @Get('stock-counts/to-approve')
  @RequirePermission('stock.adjustment.approve')
  @RequireEntitlement('mart.pos')
  countsToApprove(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.counts.toApprove(auth, parse(stationQuery, query).stationId);
  }

  @Get('stock-counts/:id')
  @RequirePermission('stock.count')
  @RequireEntitlement('mart.pos')
  count(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.counts.get(auth, id);
  }

  /** INV-06: the same count, for an approver who does not count (an accountant). */
  @Get('stock-counts/:id/review')
  @RequirePermission('stock.adjustment.approve')
  @RequireEntitlement('mart.pos')
  reviewCount(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.counts.get(auth, id);
  }

  @Post('stock-counts')
  @RequirePermission('stock.count')
  @RequireEntitlement('mart.pos')
  startCount(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.counts.start(auth, parse(stockCountStartInput, body));
  }

  @Post('stock-counts/:id/entries')
  @HttpCode(200)
  @RequirePermission('stock.count')
  @RequireEntitlement('mart.pos')
  enterCount(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.counts.addEntries(auth, id, parse(stockCountEntriesInput, body).entries);
  }

  @Post('stock-counts/:id/submit')
  @HttpCode(200)
  @RequirePermission('stock.count')
  @RequireEntitlement('mart.pos')
  submitCount(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.counts.submit(auth, id);
  }

  @Post('stock-counts/:id/decide')
  @HttpCode(200)
  @RequirePermission('stock.adjustment.approve')
  @RequireEntitlement('mart.pos')
  decideCount(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.counts.decide(auth, id, parse(stockCountDecisionInput, body));
  }

  @Post('stock-counts/:id/cancel')
  @HttpCode(200)
  @RequirePermission('stock.count')
  @RequireEntitlement('mart.pos')
  cancelCount(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.counts.cancel(auth, id, parse(stockCountCancelInput, body).reason);
  }

  @Get('write-offs')
  @RequirePermission('stock.writeoff.request')
  @RequireEntitlement('mart.pos')
  listWriteOffs(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    const { stationId, status } = parse(stockWriteOffQuery, query);
    return this.writeOffs.list(auth, stationId, status);
  }

  @Get('write-offs/to-approve')
  @RequirePermission('stock.adjustment.approve')
  @RequireEntitlement('mart.pos')
  writeOffsToApprove(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.writeOffs.toApprove(auth, parse(stationQuery, query).stationId);
  }

  @Get('write-offs/:id')
  @RequirePermission('stock.writeoff.request')
  @RequireEntitlement('mart.pos')
  writeOff(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.writeOffs.get(auth, id);
  }

  /** INV-07: the same write-off, for an approver who does not ask for any (an accountant). */
  @Get('write-offs/:id/review')
  @RequirePermission('stock.adjustment.approve')
  @RequireEntitlement('mart.pos')
  reviewWriteOff(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.writeOffs.get(auth, id);
  }

  @Post('write-offs')
  @RequirePermission('stock.writeoff.request')
  @RequireEntitlement('mart.pos')
  requestWriteOff(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.writeOffs.request(auth, parse(stockWriteOffInput, body));
  }

  @Post('write-offs/:id/decide')
  @HttpCode(200)
  @RequirePermission('stock.adjustment.approve')
  @RequireEntitlement('mart.pos')
  decideWriteOff(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.writeOffs.decide(auth, id, parse(stockWriteOffDecisionInput, body));
  }

  @Get('transfers')
  @RequirePermission('stock.transfer')
  @RequireEntitlement('mart.pos')
  listTransfers(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    const { stationId, status } = parse(stockTransferQuery, query);
    return this.transfers.list(auth, stationId, status);
  }

  /** INV-10: the stations the station may send to, by name. */
  @Get('transfers/destinations')
  @RequirePermission('stock.transfer')
  @RequireEntitlement('mart.pos')
  transferDestinations(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.transfers.destinations(auth, parse(stationQuery, query).stationId);
  }

  @Get('transfers/:id')
  @RequirePermission('stock.transfer')
  @RequireEntitlement('mart.pos')
  transfer(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.transfers.get(auth, id);
  }

  @Post('transfers')
  @RequirePermission('stock.transfer')
  @RequireEntitlement('mart.pos')
  sendTransfer(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.transfers.send(auth, parse(stockTransferInput, body));
  }

  @Post('transfers/:id/arrival')
  @HttpCode(200)
  @RequirePermission('stock.transfer')
  @RequireEntitlement('mart.pos')
  transferArrived(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.transfers.arrive(auth, id, parse(stockTransferArrivalInput, body));
  }

  /** INV-10 (CTO, 1 Jan 2027): a transfer sent by mistake, taken back by its sender while on the way. */
  @Post('transfers/:id/take-back')
  @HttpCode(200)
  @RequirePermission('stock.transfer')
  @RequireEntitlement('mart.pos')
  takeBackTransfer(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.transfers.takeBack(auth, id, parse(stockTransferTakeBackInput, body));
  }

  /** INV-06, INV-07: the station's adjustment limit, for whoever approves. */
  @Get('adjustment-limit')
  @RequirePermission('stock.adjustment.approve')
  @RequireEntitlement('mart.pos')
  adjustmentLimit(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.writeOffs.limit(auth, parse(stationQuery, query).stationId);
  }

  /** INV-06, INV-07 (CTO, 29 Dec): only an owner sets it, audited. */
  @Put('adjustment-limit')
  @RequirePermission('company.settings.manage')
  @RequireEntitlement('mart.pos')
  setAdjustmentLimit(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.writeOffs.setLimit(auth, parse(stockAdjustmentLimitInput, body));
  }

  /** INV-08: the station's items at or below their reorder level, with what to order. */
  @Get('reorder')
  @RequirePermission('purchase.order.create')
  @RequireEntitlement('mart.pos')
  reorder(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.alerts.reorder(auth, parse(stationQuery, query).stationId);
  }

  /** INV-09: the station's batches near expiry, or expired, still in stock. */
  @Get('near-expiry')
  @RequirePermission('purchase.order.create')
  @RequireEntitlement('mart.pos')
  nearExpiry(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.alerts.nearExpiry(auth, parse(stationQuery, query).stationId);
  }

  /** INV-09: every member may read the near-expiry window, as /settings. */
  @Get('stock-alert-settings')
  @RequireEntitlement('mart.pos')
  alertSettings(@TenantCaller() auth: TenantAuth) {
    return this.alerts.settings(auth);
  }

  /** INV-09: a company setting, as the till's (BR-MRT-04), audited. */
  @Patch('stock-alert-settings')
  @RequirePermission('company.settings.manage')
  @RequireEntitlement('mart.pos')
  updateAlertSettings(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.alerts.updateSettings(auth, parse(stockAlertSettingsInput, body));
  }
}
