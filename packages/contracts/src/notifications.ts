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
  /** NOT-01: the trading day of the shift the notification is about, as 2026-12-24; null when it is not about a shift. */
  tradingDay: string | null;
  /**
   * BR-SHF-03, for a meter that does not follow the last one: how far the nozzle opened from its last closing
   * meter, in ml, above zero above it. null for any other notification.
   */
  meterGapMl: string | null;
  /** The same notification's nozzle, as "Pump 1 A"; null for any other notification. */
  meterNozzle: string | null;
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

// NOT-07: where a person's push messages go.

/**
 * The server sends to this address, so it only takes one at a browser maker's own push service: Chrome,
 * Firefox, Edge on Windows or Safari.
 */
const PUSH_SERVICE =
  /^https:\/\/([a-z0-9-]+\.)*(fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)\//;

const pushEndpoint = z
  .string()
  .max(2000)
  .regex(PUSH_SERVICE, 'This browser’s push service is not supported');

export const pushTokenInput = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('app'),
    token: z.string().regex(/^Expo(nent)?PushToken\[[\w-]{1,200}\]$/, 'Not an Expo push token'),
  }),
  z.object({
    kind: z.literal('browser'),
    endpoint: pushEndpoint,
    keys: z.object({
      p256dh: z.string().regex(/^[\w-]{87}=?$/, 'Not a push key'),
      auth: z.string().regex(/^[\w-]{22}(==)?$/, 'Not a push key'),
    }),
  }),
]);
export type PushTokenInput = z.infer<typeof pushTokenInput>;

export const pushOffInput = z.object({ endpoint: pushEndpoint });

/** null when this environment has no keys to send web push with. */
export interface PushSettings {
  vapidPublicKey: string | null;
}
