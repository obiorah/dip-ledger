import { z } from 'zod';

// NOT-01, NOT-02: a person's notifications and how they want to get them.

export interface NotificationItem {
  id: string;
  type: string;
  title: string;
  body: string;
  /** Names and amounts; empty when there are none. */
  detail: string;
  stationId: string | null;
  entityType: string;
  entityId: string;
  createdAt: string;
  readAt: string | null;
}

export interface NotificationInbox {
  unread: number;
  /** Newest first. */
  items: NotificationItem[];
}

export const notificationsReadInput = z.object({
  ids: z.array(z.guid()).min(1).max(200),
});
export type NotificationsReadInput = z.infer<typeof notificationsReadInput>;

/** A row of `notification_reads` from a device. When it was read is the upload entry's createdAt. */
export const notificationReadUpload = z.object({
  notification_id: z.guid('An id is missing'),
});

export interface NotificationPreference {
  type: string;
  name: string;
  channels: { channel: string; enabled: boolean; locked: boolean }[];
}

/** The API checks the type and channel, and that the person may turn it off (NOT-02). */
export const notificationPreferenceInput = z.object({
  type: z.string().max(50),
  channel: z.string().max(20),
  enabled: z.boolean(),
});
export type NotificationPreferenceInput = z.infer<typeof notificationPreferenceInput>;
