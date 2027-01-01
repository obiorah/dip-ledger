// NFR-11: infra/dokploy/restore.sh runs this after a backup was put back, before anything else starts.
import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AuditService } from '../audit/audit.service.js';
import { EntitlementService } from '../auth/entitlement.service.js';
import { DatabaseModule } from '../database/database.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { CONSOLE_DATABASE, consoleDatabaseFromEnv } from '../platform/console-database.js';
import { AddonsService } from './addons.service.js';
import { AfterRestore } from './after-restore.js';
import { BillingService } from './billing.service.js';
import { Paystack } from './paystack.js';
import { PlanChangesService } from './plan-changes.service.js';

// The worker sends what is to be sent once it starts: no job is made here.
process.env.JOBS_CAPTURE = 'true';

@Module({
  imports: [DatabaseModule, NotificationsModule],
  providers: [
    { provide: CONSOLE_DATABASE, useFactory: consoleDatabaseFromEnv },
    AuditService,
    EntitlementService,
    Paystack,
    BillingService,
    AddonsService,
    PlanChangesService,
    AfterRestore,
  ],
})
class AfterRestoreModule {}

const app = await NestFactory.createApplicationContext(AfterRestoreModule, {
  logger: ['error', 'warn'],
});
try {
  const result = await app.get(AfterRestore).run();
  if (!result) console.log('There is nothing to check at Paystack.');
  else {
    console.log(`Payments at Paystack: ${result.known} known, ${result.booked} booked again.`);
    if (result.unclear.length > 0)
      console.log(
        `${result.unclear.length} could not be booked. Look at each at Paystack, and give the money back or set the plan in the console. The saved card of these businesses was forgotten, so that nobody is charged twice:\n${result.unclear.map((line) => `  ${line}`).join('\n')}`,
      );
  }
} catch (error) {
  console.error(`Paystack could not be asked: ${(error as Error).message}`);
  process.exitCode = 1;
} finally {
  await app.close();
}
