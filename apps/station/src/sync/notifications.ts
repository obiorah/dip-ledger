import {
  isNotificationType,
  notificationText,
  type NotificationParams,
  type NotificationText,
  type NotificationType,
} from '@dip-ledger/domain';

// NOT-01: the inbox on the device, from the rows that sync down.

export interface NotificationRow {
  id: string;
  user_id: string;
  type: string;
  entity_id: string;
  /** JSON, as it syncs. */
  params: string;
  created_at: string;
  /** SQLite has no booleans. */
  is_read: number;
}

export interface InboxItem extends NotificationText {
  id: string;
  userId: string;
  type: NotificationType;
  entityId: string;
  /** DEV-09: about a record the server holds, which is decided in the back office. */
  held: boolean;
  createdAt: string;
  read: boolean;
}

/** A type this build doesn't know yet, from a newer server, is left out until the app is updated. */
export function inboxItems(rows: readonly NotificationRow[]): InboxItem[] {
  return rows.flatMap((row) => {
    if (!isNotificationType(row.type)) return [];
    const params = JSON.parse(row.params) as NotificationParams;
    return [
      {
        id: row.id,
        userId: row.user_id,
        type: row.type,
        entityId: row.entity_id,
        // POS-11: a till's difference is decided at its till or on the web, so it has no link here either.
        held: params.record === 'held' || params.record === 'till',
        createdAt: row.created_at,
        read: row.is_read === 1,
        ...notificationText(row.type, params),
      },
    ];
  });
}
