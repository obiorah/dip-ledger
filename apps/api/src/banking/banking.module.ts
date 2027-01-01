import { Module } from '@nestjs/common';
import { BankAccountsService } from './bank-accounts.service.js';
import { BankingController } from './banking.controller.js';
import { LodgementsService } from './lodgements.service.js';
import { MatchingService } from './matching.service.js';
import { StatementsService } from './statements.service.js';

// RPT-09 (P1.7, ADR 0025): the cash taken to the bank, and the bank's statements.
@Module({
  controllers: [BankingController],
  providers: [BankAccountsService, LodgementsService, StatementsService, MatchingService],
})
export class BankingModule {}
