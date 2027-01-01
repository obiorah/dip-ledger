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
  Req,
  StreamableFile,
} from '@nestjs/common';
import {
  addMinAppVersionInput,
  addOverrideInput,
  addVatRateInput,
  applyCouponInput,
  companySettingsInput,
  contactExportInput,
  contactListQuery,
  emailSettingsInput,
  endOverrideInput,
  extendTrialInput,
  licenceDecisionInput,
  paystackSettingsInput,
  providerBackInput,
  suspensionInput,
  tenantListQuery,
  transferReceivedInput,
  signUpEmailsInput,
  trialDaysInput,
} from '@dip-ledger/contracts';
import { BillingService } from '../billing/billing.service.js';
import { parse, type ApiRequest } from '../common/http.js';
import type { PlatformAdmin } from './admin-log.js';
import { ContactExportService } from './contact-export.service.js';
import { PlatformReader } from './platform-reader.js';
import { PlatformSettingsService } from './platform-settings.service.js';
import { ProviderSettingsService } from './provider-settings.service.js';
import { CurrentAdmin, PlatformAdminOnly } from './platform.guard.js';
import { TenantActionsService } from './tenant-actions.service.js';

/** ADM-02 to ADM-04, ADM-11, ONB-06: the tenants, as the Dip Ledger team sees them. */
@Controller('platform')
@PlatformAdminOnly()
export class PlatformTenantsController {
  constructor(
    private readonly reader: PlatformReader,
    private readonly actions: TenantActionsService,
    private readonly billing: BillingService,
    private readonly contactFiles: ContactExportService,
  ) {}

  @Get('tenants')
  list(@Query() query: unknown) {
    return this.reader.tenants(parse(tenantListQuery, query));
  }

  @Get('tenants/:id')
  one(@Param('id', ParseUUIDPipe) id: string) {
    return this.reader.tenant(id);
  }

  @Post('tenants/:id/trial')
  @HttpCode(204)
  trial(
    @CurrentAdmin() admin: PlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.actions.extendTrial(admin, id, parse(extendTrialInput, body));
  }

  @Post('tenants/:id/coupon')
  @HttpCode(204)
  coupon(
    @CurrentAdmin() admin: PlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.actions.applyCoupon(admin, id, parse(applyCouponInput, body));
  }

  /** BIL-03: the money is on the account. */
  @Post('tenants/:id/transfers/:billId')
  @HttpCode(204)
  transfer(
    @CurrentAdmin() by: PlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('billId', ParseUUIDPipe) billId: string,
    @Body() body: unknown,
  ) {
    const { amountKobo, bankReference } = parse(transferReceivedInput, body);
    return this.billing.transferReceived(id, billId, {
      amountKobo: BigInt(amountKobo),
      bankReference,
      by,
    });
  }

  @Post('tenants/:id/suspension')
  @HttpCode(204)
  suspension(
    @CurrentAdmin() admin: PlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.actions.setSuspended(admin, id, parse(suspensionInput, body));
  }

  @Post('tenants/:id/overrides')
  @HttpCode(204)
  addOverride(
    @CurrentAdmin() admin: PlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.actions.addOverride(admin, id, parse(addOverrideInput, body));
  }

  @Post('tenants/:id/overrides/:overrideId/end')
  @HttpCode(204)
  endOverride(
    @CurrentAdmin() admin: PlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('overrideId', ParseUUIDPipe) overrideId: string,
    @Body() body: unknown,
  ) {
    return this.actions.endOverride(admin, id, overrideId, parse(endOverrideInput, body));
  }

  @Get('contacts')
  contacts(@Query() query: unknown) {
    return this.reader.contacts(parse(contactListQuery, query));
  }

  /** A POST, because every file is written in the console's log. */
  @Post('contacts/export')
  async exportContacts(@CurrentAdmin() admin: PlatformAdmin, @Body() body: unknown) {
    const input = parse(contactExportInput, body);
    return new StreamableFile(await this.contactFiles.file(admin, input), {
      type:
        input.format === 'csv'
          ? 'text/csv; charset=utf-8'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      disposition: `attachment; filename="dip-ledger-contacts-${input.purpose}.${input.format}"`,
    });
  }

  @Get('licences')
  licences() {
    return this.reader.waitingLicences();
  }

  @Get('licences/:id/file')
  licenceFile(@CurrentAdmin() admin: PlatformAdmin, @Param('id', ParseUUIDPipe) id: string) {
    return this.actions.licenceLink(admin, id);
  }

  @Post('licences/:id/decision')
  @HttpCode(204)
  decideLicence(
    @CurrentAdmin() admin: PlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.actions.decideLicence(admin, id, parse(licenceDecisionInput, body));
  }

  @Get('log')
  log() {
    return this.reader.log();
  }
}

/** ADM-09. */
@Controller('platform/settings')
@PlatformAdminOnly()
export class PlatformSettingsController {
  constructor(private readonly settings: PlatformSettingsService) {}

  @Get()
  read() {
    return this.settings.read();
  }

  @Put('company')
  @HttpCode(204)
  company(@CurrentAdmin() admin: PlatformAdmin, @Body() body: unknown) {
    return this.settings.setCompany(admin, parse(companySettingsInput, body));
  }

  @Put('trial')
  @HttpCode(204)
  trial(@CurrentAdmin() admin: PlatformAdmin, @Body() body: unknown) {
    return this.settings.setTrialDays(admin, parse(trialDaysInput, body).days);
  }

  @Put('sign-up-emails')
  @HttpCode(204)
  signUpEmails(@CurrentAdmin() admin: PlatformAdmin, @Body() body: unknown) {
    return this.settings.setSignUpEmails(admin, parse(signUpEmailsInput, body).perHour);
  }

  @Post('vat-rates')
  @HttpCode(204)
  vatRate(@CurrentAdmin() admin: PlatformAdmin, @Body() body: unknown) {
    return this.settings.addVatRate(admin, parse(addVatRateInput, body));
  }

  @Post('min-app-versions')
  @HttpCode(204)
  minAppVersion(@CurrentAdmin() admin: PlatformAdmin, @Body() body: unknown) {
    return this.settings.addMinAppVersion(admin, parse(addMinAppVersionInput, body));
  }
}

/** ADM-09, ADR 0032: the Paystack and ZeptoMail settings. No answer holds a secret. */
@Controller('platform/settings/providers')
@PlatformAdminOnly()
export class ProviderSettingsController {
  constructor(private readonly providers: ProviderSettingsService) {}

  @Get()
  read() {
    return this.providers.read();
  }

  @Put('paystack')
  @HttpCode(204)
  paystack(
    @Req() request: ApiRequest,
    @CurrentAdmin() admin: PlatformAdmin,
    @Body() body: unknown,
  ) {
    return this.providers.setPaystack(request, admin, parse(paystackSettingsInput, body));
  }

  @Put('email')
  @HttpCode(204)
  email(@Req() request: ApiRequest, @CurrentAdmin() admin: PlatformAdmin, @Body() body: unknown) {
    return this.providers.setEmail(request, admin, parse(emailSettingsInput, body));
  }

  @Post('paystack/back')
  @HttpCode(204)
  paystackBack(
    @Req() request: ApiRequest,
    @CurrentAdmin() admin: PlatformAdmin,
    @Body() body: unknown,
  ) {
    return this.providers.goBack(request, admin, 'paystack', parse(providerBackInput, body));
  }

  @Post('email/back')
  @HttpCode(204)
  emailBack(
    @Req() request: ApiRequest,
    @CurrentAdmin() admin: PlatformAdmin,
    @Body() body: unknown,
  ) {
    return this.providers.goBack(request, admin, 'email', parse(providerBackInput, body));
  }

  @Post('paystack/check')
  @HttpCode(204)
  checkPaystack() {
    return this.providers.checkPaystack();
  }

  @Post('email/test')
  @HttpCode(204)
  testEmail(@CurrentAdmin() admin: PlatformAdmin) {
    return this.providers.testEmail(admin);
  }
}
