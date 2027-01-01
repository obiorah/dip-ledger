import {
  bigint,
  boolean,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { plans } from './plans.js';

// Add-ons (BIL-11, BIL-13) and the platform-wide AI cap (ADM-12). Platform data like the plan
// catalogue: listed in NON_TENANT_TABLES, and app_user may read them but not change them. The admin
// console screens that edit them arrive in the ADM sprint (P1.8).

/** An add-on: a priced bundle of entitlements and limits, per station per month (BIL-13). */
export const addons = pgTable('addons', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: text('key').notNull().unique(),
  name: text('name').notNull(),
  displayOrder: integer('display_order').notNull(),
  /** draft, active or retired, as for plans (BIL-01). */
  status: text('status').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** An add-on's terms at one point in time; versioned like a plan (BIL-13, BR-SUB-06). */
export const addonVersions = pgTable(
  'addon_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    addonId: uuid('addon_id')
      .notNull()
      .references(() => addons.id),
    version: integer('version').notNull(),
    /** Price per station per month, in kobo (BR-NUM). */
    pricePerStationKobo: bigint('price_per_station_kobo', { mode: 'bigint' }).notNull(),
    /** BR-SUB-08: what it does to those on an older version, where it takes value away. */
    mode: text('mode').$type<'renewal' | 'grandfather'>().notNull().default('renewal'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique().on(table.addonId, table.version)],
);

/** The plans an add-on version can be bought on top of (BIL-13). */
export const addonVersionPlans = pgTable(
  'addon_version_plans',
  {
    addonVersionId: uuid('addon_version_id')
      .notNull()
      .references(() => addonVersions.id),
    planId: uuid('plan_id')
      .notNull()
      .references(() => plans.id),
  },
  (table) => [primaryKey({ columns: [table.addonVersionId, table.planId] })],
);

/** BIL-13: what it turns on, on each of its plans. */
export const addonVersionFeatures = pgTable(
  'addon_version_features',
  {
    addonVersionId: uuid('addon_version_id').notNull(),
    planId: uuid('plan_id').notNull(),
    featureKey: text('feature_key').notNull(),
    enabled: boolean('enabled').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.addonVersionId, table.planId, table.featureKey] }),
    foreignKey({
      name: 'addon_version_features_plan_fk',
      columns: [table.addonVersionId, table.planId],
      foreignColumns: [addonVersionPlans.addonVersionId, addonVersionPlans.planId],
    }),
  ],
);

export const addonVersionLimits = pgTable(
  'addon_version_limits',
  {
    addonVersionId: uuid('addon_version_id').notNull(),
    planId: uuid('plan_id').notNull(),
    limitKey: text('limit_key').notNull(),
    /** null = unlimited; ignored (and must be null) when followsPlatform is set. */
    value: bigint('value', { mode: 'bigint' }),
    /**
     * ADM-12: an add-on's AI monthly cap follows the platform-wide AI cap (the default for new AI
     * add-ons) or overrides it with its own value. Only the AI cap can follow the platform.
     */
    followsPlatform: boolean('follows_platform').notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.addonVersionId, table.planId, table.limitKey] }),
    foreignKey({
      name: 'addon_version_limits_plan_fk',
      columns: [table.addonVersionId, table.planId],
      foreignColumns: [addonVersionPlans.addonVersionId, addonVersionPlans.planId],
    }),
  ],
);

/**
 * ADM-12: the platform-wide AI monthly cap, in kobo per station per month, for every add-on whose
 * cap follows the platform. Append-only: each change is a new row, which records who made it, why
 * and when it takes effect, and is the change's audit trail (before = the previous row).
 * BR-SUB-07 / BR-SUB-08 decide when a change reaches an existing subscriber; see
 * platformAiCapFor in packages/domain.
 */
export const platformAiCapVersions = pgTable(
  'platform_ai_cap_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    valueKobo: bigint('value_kobo', { mode: 'bigint' }).notNull(),
    /** When the new value takes effect for new add-on subscriptions (and, if it adds value, for all). */
    effectiveAt: timestamp('effective_at', { withTimezone: true }).notNull(),
    /**
     * BR-SUB-08: when subscribers were told of a lower cap, for a change that was not made in the console. For one
     * that was, each business has its own day in addon_change_notices.
     */
    noticeSentAt: timestamp('notice_sent_at', { withTimezone: true }),
    /** BR-SUB-08: keep existing subscribers on the old value until they change add-on. */
    grandfather: boolean('grandfather').notNull().default(false),
    /** The platform admin who made the change; null for a migration. */
    createdBy: uuid('created_by'),
    reason: text('reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('platform_ai_cap_versions_effective_at_idx').on(table.effectiveAt)],
);
