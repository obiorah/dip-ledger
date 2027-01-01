import { Module } from '@nestjs/common';
import { SetupProgressController } from './setup-progress.controller.js';
import { SetupProgressService } from './setup-progress.service.js';
import { SignUpController } from './sign-up.controller.js';
import { SignUpService } from './sign-up.service.js';

/** ONB: a new business signs up and sets itself up. */
@Module({
  controllers: [SignUpController, SetupProgressController],
  providers: [SignUpService, SetupProgressService],
})
export class OnboardingModule {}
