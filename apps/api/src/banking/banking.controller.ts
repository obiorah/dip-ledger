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
} from '@nestjs/common';
import {
  bankAccountChange,
  bankAccountInput,
  bankMatchInput,
  bankPeriodQuery,
  lodgementInput,
  lodgementReversalInput,
  lodgementsQuery,
  lodgementStartInput,
  statementImportInput,
  statementPreviewInput,
  type BankAccount,
  type BankStatement,
  type LodgementsPage,
  type StatementPreview,
  type TransferMatching,
} from '@dip-ledger/contracts';
import {
  RequireEntitlement,
  RequireCompanyPermission,
  RequirePermission,
  TenantCaller,
} from '../auth/decorators.js';
import { parse, type TenantAuth } from '../common/http.js';
import { assertSeesCash, BANK_FEATURES } from './bank-access.js';
import { BankAccountsService } from './bank-accounts.service.js';
import { LodgementsService } from './lodgements.service.js';
import { MatchingService } from './matching.service.js';
import { StatementsService } from './statements.service.js';

/** RPT-09 (P1.7): bank accounts, lodgements, bank statements and the matches with recorded transfers. Who may do what is in bank-access.ts. */
@Controller('bank')
@RequireEntitlement(BANK_FEATURES)
export class BankingController {
  constructor(
    private readonly accounts: BankAccountsService,
    private readonly lodgements: LodgementsService,
    private readonly statements: StatementsService,
    private readonly matching: MatchingService,
  ) {}

  @Get('accounts')
  @RequirePermission('reports.company.view')
  listAccounts(@TenantCaller() auth: TenantAuth): Promise<BankAccount[]> {
    return this.accounts.list(auth);
  }

  @Post('accounts')
  @RequireCompanyPermission('reports.company.view')
  addAccount(@TenantCaller() auth: TenantAuth, @Body() body: unknown): Promise<BankAccount> {
    return this.accounts.add(auth, parse(bankAccountInput, body));
  }

  @Patch('accounts/:id')
  @RequireCompanyPermission('reports.company.view')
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

  /** Where a station's running total starts. */
  @Put('lodgements/start')
  @HttpCode(204)
  @RequirePermission('company.settings.manage')
  setStart(@TenantCaller() auth: TenantAuth, @Body() body: unknown): Promise<void> {
    return this.lodgements.setStart(auth, parse(lodgementStartInput, body));
  }

  @Get('statements')
  @RequirePermission('reports.company.view')
  listStatements(@TenantCaller() auth: TenantAuth): Promise<BankStatement[]> {
    return this.statements.list(auth);
  }

  /** Reads the file and keeps nothing. */
  @Post('statements/preview')
  @HttpCode(200)
  @RequirePermission('reports.company.view')
  preview(@TenantCaller() auth: TenantAuth, @Body() body: unknown): Promise<StatementPreview> {
    return this.statements.preview(auth, parse(statementPreviewInput, body));
  }

  @Post('statements')
  @RequirePermission('reports.company.view')
  importStatement(@TenantCaller() auth: TenantAuth, @Body() body: unknown): Promise<BankStatement> {
    return this.statements.import(auth, parse(statementImportInput, body));
  }

  @Post('statements/:id/reversal')
  @HttpCode(204)
  @RequirePermission('reports.company.view')
  reverseStatement(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<void> {
    return this.statements.reverse(auth, id, parse(lodgementReversalInput, body).reason);
  }

  @Get('matches')
  @RequirePermission('reports.company.view')
  matches(@TenantCaller() auth: TenantAuth, @Query() query: unknown): Promise<TransferMatching> {
    return this.matching.page(auth, parse(bankPeriodQuery, query));
  }

  @Post('matches')
  @HttpCode(204)
  @RequirePermission('reports.company.view')
  match(@TenantCaller() auth: TenantAuth, @Body() body: unknown): Promise<void> {
    return this.matching.match(auth, parse(bankMatchInput, body));
  }

  @Post('matches/:id/undo')
  @HttpCode(204)
  @RequirePermission('reports.company.view')
  undoMatch(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    return this.matching.undo(auth, id);
  }
}
