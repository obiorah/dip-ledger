import { Module } from '@nestjs/common';
import { SignUpController } from './sign-up.controller.js';
import { SignUpService } from './sign-up.service.js';

/** ONB: a new business signs up and sets itself up. */
@Module({ controllers: [SignUpController], providers: [SignUpService] })
export class OnboardingModule {}
