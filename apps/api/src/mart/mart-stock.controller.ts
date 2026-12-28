import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  StreamableFile,
} from '@nestjs/common';
import {
  purchaseOrderCancelInput,
  purchaseOrderInput,
  purchaseOrderQuery,
  purchaseOrderSendInput,
  stationQuery,
  supplierArchiveInput,
  supplierInput,
  supplierListQuery,
} from '@dip-ledger/contracts';
import { RequireEntitlement, RequirePermission, TenantCaller } from '../auth/decorators.js';
import { parse, type TenantAuth } from '../common/http.js';
import { PurchaseOrdersService } from './purchase-orders.service.js';
import { SuppliersService } from './suppliers.service.js';

/** INV-02, INV-11: suppliers and purchase orders in the back office. Station scope is in the services. */
@Controller('mart')
export class MartStockController {
  constructor(
    private readonly suppliers: SuppliersService,
    private readonly orders: PurchaseOrdersService,
  ) {}

  /** Whoever may order sees the suppliers; bank details and terms only with supplier.manage. */
  @Get('suppliers')
  @RequirePermission('purchase.order.create')
  @RequireEntitlement('mart.pos')
  listSuppliers(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.suppliers.list(auth, parse(supplierListQuery, query).archived === 'true');
  }

  @Post('suppliers')
  @RequirePermission('supplier.manage')
  @RequireEntitlement('mart.pos')
  createSupplier(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.suppliers.create(auth, parse(supplierInput, body));
  }

  @Put('suppliers/:id')
  @RequirePermission('supplier.manage')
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
  @RequirePermission('supplier.manage')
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
}
