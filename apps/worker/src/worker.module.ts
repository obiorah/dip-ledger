import { Module } from '@nestjs/common';
import { HelloService } from './hello.service.js';

@Module({ providers: [HelloService] })
export class WorkerModule {}
