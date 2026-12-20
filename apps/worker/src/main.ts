import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module.js';

// Stays up for the jobs on the queue, which JobsModule takes (apps/api/src/worker.module.ts).
const app = await NestFactory.createApplicationContext(WorkerModule);
app.enableShutdownHooks();
