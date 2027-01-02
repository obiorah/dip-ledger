import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { SyncModule } from '../sync/sync.module.js';
import { JobQueue } from './job-queue.js';
import { LiveBus } from './live-bus.js';
import { LiveGateway } from './live.gateway.js';
import { NotificationReadsSync } from './notification-reads.sync.js';
import { NotificationsController } from './notifications.controller.js';
import { RecordChangesInterceptor } from './record-changes.interceptor.js';
import { NotificationsService } from './notifications.service.js';
import { ShiftAlertsService } from './shift-alerts.service.js';

/** What raises notifications. Global: any module may. */
@Global()
@Module({
  providers: [JobQueue, LiveBus, NotificationsService, ShiftAlertsService],
  exports: [JobQueue, LiveBus, NotificationsService, ShiftAlertsService],
})
export class NotificationsModule {}

/** NOT-01, NOT-02, PERF-5: each person's own inbox, over HTTP, the live socket and device sync. */
@Module({
  imports: [SyncModule],
  controllers: [NotificationsController],
  providers: [
    LiveGateway,
    NotificationReadsSync,
    { provide: APP_INTERCEPTOR, useClass: RecordChangesInterceptor },
  ],
})
export class InboxModule {}
