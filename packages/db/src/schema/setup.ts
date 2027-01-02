import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { stations } from './staff.js';
import { tenants } from './tenants.js';

// Station setup, the catalogue and prices (SET-01 to SET-14). Nothing here is deleted by the API:
// `archived_at` hides a row from selection and reports keep it (SET-14).
//
// Quantities are thousandths of the product's unit (`_milli`): for a product in litres that is
// millilitres (BR-NUM-01). Every reference includes tenant_id (rls-check rule 4), and rows of one
// station refer to each other through station_id too, so a nozzle can't draw from another station's tank.

const tenantId = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id);
const at = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => at('created_at').notNull().defaultNow();

/** SET-07: the tenant's own product fields, at most 10 in use (checked by the API). */
export const productCustomFields = pgTable(
  'product_custom_fields',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    name: text('name').notNull(),
    createdAt: createdAt(),
    archivedAt: at('archived_at'),
  },
  (table) => [unique('product_custom_fields_tenant_id_name_key').on(table.tenantId, table.name)],
);

export const productCategories = pgTable(
  'product_categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    name: text('name').notNull(),
    /** SET-09: which starter category it was loaded from, or null for the tenant's own. */
    starterKey: text('starter_key'),
    createdAt: createdAt(),
    archivedAt: at('archived_at'),
  },
  (table) => [
    unique('product_categories_tenant_id_id_key').on(table.tenantId, table.id),
    unique('product_categories_tenant_id_name_key').on(table.tenantId, table.name),
  ],
);

/** Fuel products (SET-02) and mart items (SET-07). Archiving one is "deactivate". */
export const products = pgTable(
  'products',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    /** fuel or mart. */
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    /** Fuel: litre, kg or scm. Mart: the base unit stock is kept in, e.g. "piece" (BR-MRT-02). */
    unit: text('unit').notNull(),
    /** SET-02: PMS, AGO, DPK or LPG for a preset, whatever it is renamed to. */
    presetKey: text('preset_key'),
    categoryId: uuid('category_id'),
    brand: text('brand'),
    sku: text('sku'),
    /** standard, zero_rated or exempt (BR-MRT-06). */
    vatStatus: text('vat_status').notNull(),
    trackExpiry: boolean('track_expiry').notNull().default(false),
    /** POS-12: a mart item attendants may sell from their shift, such as a lubricant or a gas cylinder. */
    forecourt: boolean('forecourt').notNull().default(false),
    /** BR-MRT-03: a drum: the item, kept in litres, that one base unit of this turns into when opened. */
    opensIntoId: uuid('opens_into_id'),
    /** BR-MRT-02, BR-MRT-03: and how many litres that is, thousandths. */
    opensIntoMilli: bigint('opens_into_milli', { mode: 'bigint' }),
    /** SET-07: values of the tenant's custom fields, by field id. */
    customFields: jsonb('custom_fields').$type<Record<string, string>>().notNull().default({}),
    createdAt: createdAt(),
    archivedAt: at('archived_at'),
  },
  (table) => [
    unique('products_tenant_id_id_key').on(table.tenantId, table.id),
    unique('products_tenant_id_sku_key').on(table.tenantId, table.sku),
    unique('products_tenant_id_preset_key_key').on(table.tenantId, table.presetKey),
    foreignKey({
      name: 'products_category_fk',
      columns: [table.tenantId, table.categoryId],
      foreignColumns: [productCategories.tenantId, productCategories.id],
    }),
    foreignKey({
      name: 'products_opens_into_fk',
      columns: [table.tenantId, table.opensIntoId],
      foreignColumns: [table.tenantId, table.id],
    }),
  ],
);

/** SET-07, BR-MRT-02: a pack the item is also sold or bought in, with its fixed factor. */
export const productUnits = pgTable(
  'product_units',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    productId: uuid('product_id').notNull(),
    name: text('name').notNull(),
    /** Thousandths of the base unit in one pack: a pack of 12 is 12000. */
    factorMilli: bigint('factor_milli', { mode: 'bigint' }).notNull(),
    archivedAt: at('archived_at'),
  },
  (table) => [
    unique('product_units_tenant_id_product_id_id_key').on(
      table.tenantId,
      table.productId,
      table.id,
    ),
    unique('product_units_tenant_id_product_id_name_key').on(
      table.tenantId,
      table.productId,
      table.name,
    ),
    foreignKey({
      name: 'product_units_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
  ],
);

/**
 * SET-07: a variant of an item, by size, grade or colour. Descriptive only in Phase 1: prices and stock
 * per pack or unit come with MWH in Phase 2 (CTO decision, 19 Dec 2026).
 */
export const productVariants = pgTable(
  'product_variants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    productId: uuid('product_id').notNull(),
    size: text('size'),
    grade: text('grade'),
    colour: text('colour'),
    archivedAt: at('archived_at'),
  },
  (table) => [
    unique('product_variants_key')
      .on(table.tenantId, table.productId, table.size, table.grade, table.colour)
      .nullsNotDistinct(),
    foreignKey({
      name: 'product_variants_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
  ],
);

/** SET-07: one or more barcodes of an item. A code names one item in the tenant. */
export const barcodes = pgTable(
  'barcodes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    productId: uuid('product_id').notNull(),
    code: text('code').notNull(),
  },
  (table) => [
    unique('barcodes_tenant_id_code_key').on(table.tenantId, table.code),
    index('barcodes_product_idx').on(table.tenantId, table.productId),
    foreignKey({
      name: 'barcodes_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
  ],
);

/** SET-07: the stock at which an item needs reordering, per station. */
export const productReorderLevels = pgTable(
  'product_reorder_levels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    productId: uuid('product_id').notNull(),
    levelMilli: bigint('level_milli', { mode: 'bigint' }).notNull(),
  },
  (table) => [
    unique('product_reorder_levels_key').on(table.tenantId, table.stationId, table.productId),
    foreignKey({
      name: 'product_reorder_levels_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'product_reorder_levels_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
  ],
);

/** SET-03. */
export const tanks = pgTable(
  'tanks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    productId: uuid('product_id').notNull(),
    name: text('name').notNull(),
    capacityMilli: bigint('capacity_milli', { mode: 'bigint' }).notNull(),
    /** The low-level alert: a quantity or a whole percentage of capacity, never both. */
    lowLevelMilli: bigint('low_level_milli', { mode: 'bigint' }),
    lowLevelPercent: integer('low_level_percent'),
    /** What can't be pumped out. */
    deadStockMilli: bigint('dead_stock_milli', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    createdAt: createdAt(),
    archivedAt: at('archived_at'),
  },
  (table) => [
    unique('tanks_tenant_id_station_id_id_key').on(table.tenantId, table.stationId, table.id),
    unique('tanks_tenant_id_station_id_name_key').on(table.tenantId, table.stationId, table.name),
    foreignKey({
      name: 'tanks_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'tanks_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
  ],
);

/**
 * SET-03: the calibration chart, dip height to volume. A new chart replaces the rows; the old one
 * stays in the audit entry of the change.
 */
export const tankCalibrationRows = pgTable(
  'tank_calibration_rows',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    tankId: uuid('tank_id').notNull(),
    dipMm: integer('dip_mm').notNull(),
    volumeMilli: bigint('volume_milli', { mode: 'bigint' }).notNull(),
  },
  (table) => [
    unique('tank_calibration_rows_key').on(table.tenantId, table.tankId, table.dipMm),
    foreignKey({
      name: 'tank_calibration_rows_tank_fk',
      columns: [table.tenantId, table.stationId, table.tankId],
      foreignColumns: [tanks.tenantId, tanks.stationId, tanks.id],
    }),
  ],
);

/** SET-04, SET-06. */
export const pumps = pgTable(
  'pumps',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    name: text('name').notNull(),
    /** SET-06: set while out of service. The history is pump_service_events. */
    outOfServiceAt: at('out_of_service_at'),
    outOfServiceReason: text('out_of_service_reason'),
    /** When the last service event happened, so one that arrives late from a device can't undo a newer one. */
    serviceChangedAt: at('service_changed_at'),
    createdAt: createdAt(),
    archivedAt: at('archived_at'),
  },
  (table) => [
    unique('pumps_tenant_id_station_id_id_key').on(table.tenantId, table.stationId, table.id),
    unique('pumps_tenant_id_station_id_name_key').on(table.tenantId, table.stationId, table.name),
    foreignKey({
      name: 'pumps_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
  ],
);

/** SET-06, SET-S4: a pump taken out of service or put back. Append-only. */
export const pumpServiceEvents = pgTable(
  'pump_service_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    pumpId: uuid('pump_id').notNull(),
    outOfService: boolean('out_of_service').notNull(),
    reason: text('reason'),
    createdBy: uuid('created_by').notNull(),
    /** When it happened: on a device, its server-corrected time (DEV-04). */
    createdAt: createdAt(),
    deviceId: uuid('device_id'),
  },
  (table) => [
    foreignKey({
      name: 'pump_service_events_pump_fk',
      columns: [table.tenantId, table.stationId, table.pumpId],
      foreignColumns: [pumps.tenantId, pumps.stationId, pumps.id],
    }),
  ],
);

/** SET-04: a nozzle draws from exactly one tank, of its own station. */
export const nozzles = pgTable(
  'nozzles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    pumpId: uuid('pump_id').notNull(),
    tankId: uuid('tank_id').notNull(),
    name: text('name').notNull(),
    /** SET-05: set once at setup, litres as read (BR-NUM-03). */
    startingMeter: numeric('starting_meter', { precision: 14, scale: 2 }).notNull(),
    /** The current reading. Shifts (P1.3) and meter resets move it, nothing else. */
    meterReading: numeric('meter_reading', { precision: 14, scale: 2 }).notNull(),
    createdAt: createdAt(),
    archivedAt: at('archived_at'),
  },
  (table) => [
    unique('nozzles_tenant_id_station_id_id_key').on(table.tenantId, table.stationId, table.id),
    unique('nozzles_tenant_id_pump_id_name_key').on(table.tenantId, table.pumpId, table.name),
    foreignKey({
      name: 'nozzles_pump_fk',
      columns: [table.tenantId, table.stationId, table.pumpId],
      foreignColumns: [pumps.tenantId, pumps.stationId, pumps.id],
    }),
    foreignKey({
      name: 'nozzles_tank_fk',
      columns: [table.tenantId, table.stationId, table.tankId],
      foreignColumns: [tanks.tenantId, tanks.stationId, tanks.id],
    }),
  ],
);

/** SET-05: the only way to change a meter outside a shift. Append-only. */
export const meterResets = pgTable(
  'meter_resets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    nozzleId: uuid('nozzle_id').notNull(),
    /** What the meter read before the reset. */
    oldReading: numeric('old_reading', { precision: 14, scale: 2 }).notNull(),
    /** What the old meter finally read, and where the new one starts. */
    oldFinal: numeric('old_final', { precision: 14, scale: 2 }).notNull(),
    newStart: numeric('new_start', { precision: 14, scale: 2 }).notNull(),
    reason: text('reason').notNull(),
    photoKey: text('photo_key'),
    createdBy: uuid('created_by').notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: 'meter_resets_nozzle_fk',
      columns: [table.tenantId, table.stationId, table.nozzleId],
      foreignColumns: [nozzles.tenantId, nozzles.stationId, nozzles.id],
    }),
  ],
);

/**
 * SET-10 to SET-13, BR-PRC-01: prices are added, never edited; the history is the table. Afterwards only
 * a station price may be given an end, and a price that has not started may be cancelled (CTO decisions,
 * 19 Dec 2026). A second price for the same product, unit, scope and effective time is refused by
 * prices_scope_effective_at_key, which is in migration 0016: cancelled prices do not count.
 */
export const prices = pgTable(
  'prices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    productId: uuid('product_id').notNull(),
    /** null = the product's base unit; else the pack it prices. */
    unitId: uuid('unit_id'),
    /** null = the company price. */
    stationId: uuid('station_id'),
    priceKobo: bigint('price_kobo', { mode: 'bigint' }).notNull(),
    effectiveAt: at('effective_at').notNull(),
    /** Station prices only: from then on the company price applies. */
    endsAt: at('ends_at'),
    endedBy: uuid('ended_by'),
    setBy: uuid('set_by').notNull(),
    setAt: at('set_at').notNull().defaultNow(),
    /** Set together, and only before effectiveAt. The price then never applies. */
    cancelledAt: at('cancelled_at'),
    cancelledBy: uuid('cancelled_by'),
  },
  (table) => [
    foreignKey({
      name: 'prices_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
    foreignKey({
      name: 'prices_unit_fk',
      columns: [table.tenantId, table.productId, table.unitId],
      foreignColumns: [productUnits.tenantId, productUnits.productId, productUnits.id],
    }),
    foreignKey({
      name: 'prices_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
  ],
);
