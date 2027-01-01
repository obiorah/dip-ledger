import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  StreamableFile,
} from '@nestjs/common';
import { billingInvoices, eq, type TenantDatabase } from '@dip-ledger/db';
import {
  buyAddonInput,
  cancelAddonInput,
  cancelPlanInput,
  choosePlanInput,
  payBillInput,
  quoteAddonInput,
  quotePlanInput,
} from '@dip-ledger/contracts';
import { RequirePermission, TenantCaller } from '../auth/decorators.js';
import { parse, type TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { tenantContext } from '../staff/staff-access.js';
import { BillingReader } from './billing-reader.js';
import { BillingService } from './billing.service.js';
import { invoiceNumber, invoicePdf } from './invoice-pdf.js';

const caller = (auth: TenantAuth) => ({ tenantId: auth.tenantId, userId: auth.userId });

/** BIL-02 to BIL-07: the owner's own plan and payments. Every route works while the business is read-only. */
@Controller('billing')
@RequirePermission('subscription.manage')
export class BillingController {
  constructor(
    private readonly billing: BillingService,
    private readonly reader: BillingReader,
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
  ) {}

  @Get()
  overview(@TenantCaller() auth: TenantAuth) {
    return this.reader.overview(caller(auth));
  }

  @Post('plan')
  @HttpCode(200)
  choose(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.billing.choosePlan(caller(auth), parse(choosePlanInput, body));
  }

  /** BIL-14: makes nothing; POST because it takes a choice and a coupon code. */
  @Post('quote')
  @HttpCode(200)
  quote(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.billing.quote(caller(auth), parse(quotePlanInput, body));
  }

  /** BIL-13. */
  @Post('addons')
  @HttpCode(200)
  buyAddon(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.billing.buyAddon(caller(auth), parse(buyAddonInput, body));
  }

  @Post('addons/quote')
  @HttpCode(200)
  quoteAddon(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.billing.quoteAddon(caller(auth), parse(quoteAddonInput, body).addonId);
  }

  @Post('addons/cancel')
  @HttpCode(200)
  async cancelAddon(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    await this.billing.setAddonCancelled(caller(auth), parse(cancelAddonInput, body));
    return this.reader.overview(caller(auth));
  }

  @Post('pay')
  @HttpCode(200)
  pay(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.billing.payOpen(caller(auth), parse(payBillInput, body).method);
  }

  @Post('returned')
  @HttpCode(200)
  returned(@TenantCaller() auth: TenantAuth) {
    return this.billing.returned(caller(auth));
  }

  @Post('cancel')
  @HttpCode(200)
  async cancel(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    await this.billing.setCancelled(caller(auth), parse(cancelPlanInput, body).cancelled);
    return this.reader.overview(caller(auth));
  }

  @Delete('authorization')
  @HttpCode(200)
  async removeAuthorization(@TenantCaller() auth: TenantAuth) {
    await this.billing.removeAuthorization(caller(auth));
    return this.reader.overview(caller(auth));
  }

  @Get('invoices/:id/pdf')
  @Header('cache-control', 'private, no-store')
  async pdf(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    const [invoice] = await this.db.withTenant(tenantContext(auth), (tx) =>
      tx.select().from(billingInvoices).where(eq(billingInvoices.id, id)),
    );
    if (!invoice) throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    return new StreamableFile(await invoicePdf(invoice), {
      type: 'application/pdf',
      disposition: `attachment; filename="Dip-Ledger-invoice-${invoiceNumber(invoice.number)}.pdf"`,
    });
  }
}
