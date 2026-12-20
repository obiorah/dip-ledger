import { Injectable, type OnModuleInit } from '@nestjs/common';
import { notificationReadUpload } from '@dip-ledger/contracts';
import { newRecord } from '../forecourt/shifts/shift-records.js';
import { SyncHandlerRegistry, SyncRejection } from '../sync/sync-handlers.js';
import { NotificationsService } from './notifications.service.js';

/** NOT-01: what someone read on a station device. */
@Injectable()
export class NotificationReadsSync implements OnModuleInit {
  constructor(
    private readonly handlers: SyncHandlerRegistry,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit(): void {
    this.handlers.register('notification_reads', {
      permission: null,
      apply: async (tx, entry, context) => {
        const { notification_id } = newRecord(entry, notificationReadUpload);
        const ids = [notification_id];
        if (!(await this.notifications.read(tx, context, ids, context.deviceAt, entry.id)))
          throw new SyncRejection('NOT_FOUND', 'There is no such notification.');
      },
    });
  }
}
