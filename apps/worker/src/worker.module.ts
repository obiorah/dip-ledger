import { Module } from '@nestjs/common';
import { JobsModule } from 'api/worker';
import { HelloService } from './hello.service.js';

@Module({ imports: [JobsModule], providers: [HelloService] })
export class WorkerModule {}
