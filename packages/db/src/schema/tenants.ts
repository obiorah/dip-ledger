import { sql } from 'drizzle-orm';
import { bigint, integer, jsonb, pgTable, text, time, timestamp, uuid } from 'drizzle-orm/pg-core';

// The tenant root (PLT-01). A tenant is one business; every tenant-owned table carries its id.
// RLS on this table keys on `id`: a transaction sees only the tenant it is set to. A signed-in user
// with no tenant set also sees the tenants they are an active member of (policy member_tenants),
// which the tenant switcher needs (PLT-08, ROLE-06).
//
// Better Auth's organization plugin uses this table as its `organization` model: id, name, slug,
// logo, metadata and createdAt are the plugin's fields. The rest are the PLT-14 settings.
export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  slug: text('slug').unique(),
  /** Object key of the logo in storage (under the tenant's prefix), not a URL. */
  logo: text('logo'),
  metadata: text('metadata'),
  address: text('address'),
  rcNumber: text('rc_number'),
  tin: text('tin'),
  /** Africa/Lagos time at which a trading day starts (PLT-14). */
  tradingDayStart: time('trading_day_start').notNull().default('06:00'),
  /**
   * PLT-14: every day start with the trading day it counts from, once it was changed (domain DayStart); empty before.
   * Read `tradingDays` below, never `trading_day_start`: that one is what the station phones are given (ADR 0015).
   */
  tradingDayStarts: jsonb('trading_day_starts').notNull().default([]),
  /** 'symbol' shows ₦1,250.00, 'code' shows NGN 1,250.00. */
  currencyDisplay: text('currency_display').notNull().default('symbol'),
  receiptFooter: text('receipt_footer'),
  /** PLT-07: minutes of inactivity before a shared-device session ends. */
  deviceIdleMinutes: integer('device_idle_minutes').notNull().default(5),
  /** BR-SHF-08: a cash variance up to tier 1 closes by itself, up to tier 2 needs a station manager. */
  varianceTier1Kobo: bigint('variance_tier1_kobo', { mode: 'bigint' })
    .notNull()
    .default(sql`100000`),
  varianceTier2Kobo: bigint('variance_tier2_kobo', { mode: 'bigint' })
    .notNull()
    .default(sql`1000000`),
  /** POS-01: the till's opening float unless the cashier changes it. */
  tillOpeningFloatKobo: bigint('till_opening_float_kobo', { mode: 'bigint' })
    .notNull()
    .default(sql`0`),
  /** BR-MRT-04: the till's own variance bands, set apart from the shifts' (BR-SHF-08). */
  tillVarianceTier1Kobo: bigint('till_variance_tier1_kobo', { mode: 'bigint' })
    .notNull()
    .default(sql`100000`),
  tillVarianceTier2Kobo: bigint('till_variance_tier2_kobo', { mode: 'bigint' })
    .notNull()
    .default(sql`1000000`),
  /** POS-06: the largest discount a cashier gives without a manager's PIN, in basis points of a line. */
  cashierDiscountLimitBp: integer('cashier_discount_limit_bp').notNull().default(0),
  /** POS-09: the largest refund a cashier gives without a manager's PIN. */
  cashierReturnLimitKobo: bigint('cashier_return_limit_kobo', { mode: 'bigint' })
    .notNull()
    .default(sql`0`),
  /** INV-09: batches expiring within this many days are near expiry (a tenant setting, 30 by default). */
  nearExpiryDays: integer('near_expiry_days').notNull().default(30),
  /** RPT-10: the columns and the reporting month of the NMDPRA records (domain StockRecordLayout); null = as they come. */
  stockRecordLayout: jsonb('stock_record_layout'),
  /** NOT-04: the Africa/Lagos time the daily owner summary goes out, and since when it is that time. */
  summaryTime: time('summary_time').notNull().default('22:00'),
  summaryTimeSetAt: timestamp('summary_time_set_at', { withTimezone: true }).notNull().defaultNow(),
  /** ONB-01: how many stations the owner said they have at sign-up; null for a business made otherwise. */
  plannedStations: integer('planned_stations'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** BR-NUM-04, PLT-14: the tenant's day starts (domain DayStart) for a select from `tenants`. */
export const tradingDays = sql<
  string | { from: string | null; start: string }[]
>`CASE WHEN ${tenants.tradingDayStarts} = '[]'::jsonb THEN to_jsonb(to_char(${tenants.tradingDayStart}, 'HH24:MI')) ELSE ${tenants.tradingDayStarts} END`;
