import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module.js';

// Boots, says hello and exits: the BullMQ queues that keep the process alive come with the first job.
const app = await NestFactory.createApplicationContext(WorkerModule);
app.enableShutdownHooks();
