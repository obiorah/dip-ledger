import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { expenseDecisionInput } from '@dip-ledger/contracts';
import { RequireEntitlement, RequirePermission, TenantCaller } from '../auth/decorators.js';
import { parse, type TenantAuth } from '../common/http.js';
import { EXPENSE_FEATURES, ExpensesService } from './expenses.service.js';

/**
 * EXP1-02, EXP1-03: a decision on an expense from the back office. The maker withdraws with expense.request;
 * approving, rejecting and reversing need expense.approve at its station, checked in the service.
 */
@Controller('expenses')
export class ExpensesController {
  constructor(private readonly expenses: ExpensesService) {}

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
