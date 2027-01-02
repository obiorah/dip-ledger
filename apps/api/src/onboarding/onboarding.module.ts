import { Module } from '@nestjs/common';
import { BankingModule } from '../banking/banking.module.js';
import { SyncModule } from '../sync/sync.module.js';
import { LegalController } from './legal.controller.js';
import { SampleController } from './sample/sample.controller.js';
import { SampleService } from './sample/sample.service.js';
import { SetupProgressController } from './setup-progress.controller.js';
import { SetupProgressService } from './setup-progress.service.js';
import { SignUpController } from './sign-up.controller.js';
import { SignUpService } from './sign-up.service.js';

/** ONB: a new business signs up and sets itself up. */
@Module({
  // ONB-05: the sample's records go through the same services as real ones.
  imports: [SyncModule, BankingModule],
  controllers: [SignUpController, SetupProgressController, SampleController, LegalController],
  providers: [SignUpService, SetupProgressService, SampleService],
})
export class OnboardingModule {}
