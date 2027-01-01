import { Module } from '@nestjs/common';
import { BillingReader } from './billing-reader.js';
import { BillingController } from './billing.controller.js';
import { BillingService } from './billing.service.js';
import { PlanChangesService } from './plan-changes.service.js';
import { Paystack } from './paystack.js';
import { PaystackWebhookController } from './paystack-webhook.controller.js';

/** BIL: what a business pays Dip Ledger. The worker runs the same service (JobsModule). */
@Module({
  controllers: [BillingController, PaystackWebhookController],
  providers: [BillingService, PlanChangesService, BillingReader, Paystack],
  exports: [BillingService, Paystack],
})
export class BillingModule {}
