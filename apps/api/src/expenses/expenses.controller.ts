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
  expenseCategoryChange,
  expenseCategoryInput,
  expenseDecisionInput,
  expenseInput,
  expenseSettingInput,
  expensesQuery,
  type ExpenseApproverOption,
  type ExpenseCategory,
  type ExpenseSettingSummary,
  type ExpensesPage,
} from '@dip-ledger/contracts';
import { RequireEntitlement, RequirePermission, TenantCaller } from '../auth/decorators.js';
import { parse, type TenantAuth } from '../common/http.js';
import { ExpensesOfficeService } from './expenses-office.service.js';
import { EXPENSE_FEATURES, ExpensesService } from './expenses.service.js';

/**
 * EXP1-01, EXP1-02, EXP1-05 (P1.6): the back office's expenses. Anyone who requests expenses sees those of
 * their stations; the owner keeps the categories and the limits. TODO(PRD-GAP): the PRD does not say who
 * sets a station's limit and named approver, or keeps the categories; for now company.settings.manage (the
 * owner).
 */
@Controller('expenses')
export class ExpensesController {
  constructor(
    private readonly expenses: ExpensesService,
    private readonly office: ExpensesOfficeService,
  ) {}

  @Get()
  @RequirePermission('expense.request')
  @RequireEntitlement(EXPENSE_FEATURES)
  page(@TenantCaller() auth: TenantAuth, @Query() query: unknown): Promise<ExpensesPage> {
    return this.office.page(auth, parse(expensesQuery, query));
  }

  /** EXP1-01 (CTO, 1 Jan 2027): "Record an expense" on the web: bank transfer or card only. */
  @Post()
  @HttpCode(204)
  @RequirePermission('expense.request')
  @RequireEntitlement(EXPENSE_FEATURES)
  record(@TenantCaller() auth: TenantAuth, @Body() body: unknown): Promise<void> {
    return this.expenses.recordFromWeb(auth, parse(expenseInput, body));
  }

  @Get('categories')
  @RequirePermission('expense.request')
  @RequireEntitlement(EXPENSE_FEATURES)
  categories(@TenantCaller() auth: TenantAuth): Promise<ExpenseCategory[]> {
    return this.office.categories(auth);
  }

  @Post('categories')
  @RequirePermission('company.settings.manage')
  @RequireEntitlement(EXPENSE_FEATURES)
  addCategory(@TenantCaller() auth: TenantAuth, @Body() body: unknown): Promise<ExpenseCategory> {
    return this.office.addCategory(auth, parse(expenseCategoryInput, body));
  }

  @Patch('categories/:categoryId')
  @RequirePermission('company.settings.manage')
  @RequireEntitlement(EXPENSE_FEATURES)
  changeCategory(
    @TenantCaller() auth: TenantAuth,
    @Param('categoryId', ParseUUIDPipe) categoryId: string,
    @Body() body: unknown,
  ): Promise<ExpenseCategory> {
    return this.office.changeCategory(auth, categoryId, parse(expenseCategoryChange, body));
  }

  @Get('settings')
  @RequirePermission('expense.request')
  @RequireEntitlement(EXPENSE_FEATURES)
  settings(@TenantCaller() auth: TenantAuth): Promise<ExpenseSettingSummary[]> {
    return this.office.settings(auth);
  }

  @Get('settings/:stationId/approvers')
  @RequirePermission('company.settings.manage')
  @RequireEntitlement(EXPENSE_FEATURES)
  approvers(
    @TenantCaller() auth: TenantAuth,
    @Param('stationId', ParseUUIDPipe) stationId: string,
  ): Promise<ExpenseApproverOption[]> {
    return this.office.approvers(auth, stationId);
  }

  @Put('settings/:stationId')
  @RequirePermission('company.settings.manage')
  @RequireEntitlement(EXPENSE_FEATURES)
  setSetting(
    @TenantCaller() auth: TenantAuth,
    @Param('stationId', ParseUUIDPipe) stationId: string,
    @Body() body: unknown,
  ): Promise<ExpenseSettingSummary> {
    return this.office.setSetting(auth, stationId, parse(expenseSettingInput, body));
  }

  /**
   * EXP1-02, EXP1-03: a decision on an expense. The maker withdraws with expense.request; approving,
   * rejecting and reversing need expense.approve at its station, checked in the service.
   */
  @Post(':expenseId/decision')
  @HttpCode(204)
  @RequirePermission('expense.request')
  @RequireEntitlement(EXPENSE_FEATURES)
  decide(
    @TenantCaller() auth: TenantAuth,
    @Param('expenseId', ParseUUIDPipe) expenseId: string,
    @Body() body: unknown,
  ): Promise<void> {
    return this.expenses.decideFromWeb(auth, expenseId, parse(expenseDecisionInput, body));
  }
}
