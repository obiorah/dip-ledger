import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  bankAccountChange,
  bankAccountInput,
  lodgementInput,
  lodgementReversalInput,
  lodgementsQuery,
  type BankAccount,
  type LodgementsPage,
} from '@dip-ledger/contracts';
import { RequireEntitlement, RequirePermission, TenantCaller } from '../auth/decorators.js';
import { parse, type TenantAuth } from '../common/http.js';
import { assertSeesCash, BANK_FEATURES } from './bank-access.js';
import { BankAccountsService } from './bank-accounts.service.js';
import { LodgementsService } from './lodgements.service.js';

/** RPT-09 (P1.7): bank accounts and lodgements. Who may do what is in bank-access.ts. */
@Controller('bank')
@RequireEntitlement(BANK_FEATURES)
export class BankingController {
  constructor(
    private readonly accounts: BankAccountsService,
    private readonly lodgements: LodgementsService,
  ) {}

  @Get('accounts')
  @RequirePermission('reports.company.view')
  listAccounts(@TenantCaller() auth: TenantAuth): Promise<BankAccount[]> {
    return this.accounts.list(auth);
  }

  @Post('accounts')
  @RequirePermission('reports.company.view')
  addAccount(@TenantCaller() auth: TenantAuth, @Body() body: unknown): Promise<BankAccount> {
    return this.accounts.add(auth, parse(bankAccountInput, body));
  }

  @Patch('accounts/:id')
  @RequirePermission('reports.company.view')
  changeAccount(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<BankAccount> {
    return this.accounts.change(auth, id, parse(bankAccountChange, body));
  }

  @Get('lodgements')
  @RequirePermission('reports.station.view')
  page(@TenantCaller() auth: TenantAuth, @Query() query: unknown): Promise<LodgementsPage> {
    assertSeesCash(auth);
    return this.lodgements.page(auth, parse(lodgementsQuery, query));
  }

  @Post('lodgements')
  @HttpCode(204)
  @RequirePermission('reports.company.view')
  record(@TenantCaller() auth: TenantAuth, @Body() body: unknown): Promise<void> {
    return this.lodgements.record(auth, parse(lodgementInput, body));
  }

  @Post('lodgements/:id/reversal')
  @HttpCode(204)
  @RequirePermission('reports.company.view')
  reverse(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<void> {
    return this.lodgements.reverse(auth, id, parse(lodgementReversalInput, body).reason);
  }
}
