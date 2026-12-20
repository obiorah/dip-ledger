import {
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { memberships, stations } from './staff.js';
import { tenants } from './tenants.js';

// NOT-01, NOT-02, SHF-14: what each person was told, on which channels, and whether they read it.

const tenantId = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id);
const at = (name: string) => timestamp(name, { withTimezone: true });

/** One event told to one person. Written in the transaction of the event itself; never changed. */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    /** Who is told. */
    userId: uuid('user_id').notNull(),
    type: text('type').notNull(),
    stationId: uuid('station_id'),
    /** What it is about, and the facts its words are made from (packages/domain notifications.ts). */
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    params: jsonb('params').$type<Record<string, string>>().notNull(),
    /** NOT-02: false when the person turned the inbox off for this type. */
    inApp: boolean('in_app').notNull(),
    /** The same event is told to a person once. */
    dedupeKey: text('dedupe_key').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (table) => [
    unique('notifications_dedupe_key').on(table.tenantId, table.userId, table.dedupeKey),
    unique('notifications_person_key').on(table.tenantId, table.userId, table.id),
    index('notifications_inbox_idx').on(table.tenantId, table.userId, table.createdAt),
    foreignKey({
      name: 'notifications_membership_fk',
      columns: [table.tenantId, table.userId],
      foreignColumns: [memberships.tenantId, memberships.userId],
    }),
    foreignKey({
      name: 'notifications_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
  ],
);

/** The outbox: one row for each channel a notification goes out on. The worker sends what is pending. */
export const notificationDeliveries = pgTable(
  'notification_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    userId: uuid('user_id').notNull(),
    notificationId: uuid('notification_id').notNull(),
    channel: text('channel').notNull(),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (table) => [
    unique('notification_deliveries_channel_key').on(
      table.tenantId,
      table.notificationId,
      table.channel,
    ),
    index('notification_deliveries_status_idx').on(table.tenantId, table.status),
    foreignKey({
      name: 'notification_deliveries_notification_fk',
      columns: [table.tenantId, table.userId, table.notificationId],
      foreignColumns: [notifications.tenantId, notifications.userId, notifications.id],
    }),
  ],
);

/** That the person read it, on any device or in the back office. Never changed. */
export const notificationReads = pgTable(
  'notification_reads',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    userId: uuid('user_id').notNull(),
    notificationId: uuid('notification_id').notNull(),
    readAt: at('read_at').notNull(),
  },
  (table) => [
    unique('notification_reads_key').on(table.tenantId, table.notificationId),
    foreignKey({
      name: 'notification_reads_notification_fk',
      columns: [table.tenantId, table.userId, table.notificationId],
      foreignColumns: [notifications.tenantId, notifications.userId, notifications.id],
    }),
  ],
);

/** NOT-02: a person's own choices. A type and channel without a row keeps its default. */
export const notificationPreferences = pgTable(
  'notification_preferences',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    userId: uuid('user_id').notNull(),
    type: text('type').notNull(),
    channel: text('channel').notNull(),
    enabled: boolean('enabled').notNull(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (table) => [
    unique('notification_preferences_key').on(
      table.tenantId,
      table.userId,
      table.type,
      table.channel,
    ),
    foreignKey({
      name: 'notification_preferences_membership_fk',
      columns: [table.tenantId, table.userId],
      foreignColumns: [memberships.tenantId, memberships.userId],
    }),
  ],
);
