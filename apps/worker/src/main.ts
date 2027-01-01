import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { assertReadyToStart, reportCrashes, ReportingLogger, startErrorReports } from 'api/worker';
import { keepSayingAlive } from './alive.js';
import { WorkerModule } from './worker.module.js';

startErrorReports('worker');
reportCrashes();
assertReadyToStart();

// Stays up for the jobs on the queue, which JobsModule takes (apps/api/src/worker.module.ts).
const app = await NestFactory.createApplicationContext(WorkerModule, {
  logger: new ReportingLogger(),
});
app.enableShutdownHooks();
keepSayingAlive();
