import {
  bigint,
  boolean,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

// The plan catalogue (BIL-01, BIL-12). Platform data shared by every tenant, so these tables are in
// NON_TENANT_TABLES; app_user may read them but not change them (the admin console arrives in P1.8).
// Feature and limit keys are fixed in packages/domain/src/entitlements.ts; rows only give them values.

export const plans = pgTable('plans', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: text('key').notNull().unique(),
  name: text('name').notNull(),
  displayOrder: integer('display_order').notNull(),
  /** draft, active or retired (BIL-01). */
  status: text('status').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** A plan's terms at one point in time; subscriptions point at a version (BR-SUB-08 grandfathering). */
export const planVersions = pgTable(
  'plan_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    planId: uuid('plan_id')
      .notNull()
      .references(() => plans.id),
    version: integer('version').notNull(),
    /** Price per station per month, in kobo (BR-NUM). */
    pricePerStationKobo: bigint('price_per_station_kobo', { mode: 'bigint' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique().on(table.planId, table.version)],
);

export const planVersionFeatures = pgTable(
  'plan_version_features',
  {
    planVersionId: uuid('plan_version_id')
      .notNull()
      .references(() => planVersions.id),
    featureKey: text('feature_key').notNull(),
    enabled: boolean('enabled').notNull(),
  },
  (table) => [primaryKey({ columns: [table.planVersionId, table.featureKey] })],
);

export const planVersionLimits = pgTable(
  'plan_version_limits',
  {
    planVersionId: uuid('plan_version_id')
      .notNull()
      .references(() => planVersions.id),
    limitKey: text('limit_key').notNull(),
    /** null = unlimited. */
    value: bigint('value', { mode: 'bigint' }),
  },
  (table) => [primaryKey({ columns: [table.planVersionId, table.limitKey] })],
);
