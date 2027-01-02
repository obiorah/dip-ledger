import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  date,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { nozzles, products, tanks } from './setup.js';
import { memberships, stations } from './staff.js';
import { tenants } from './tenants.js';

// Forecourt shifts and fuel sales (SHF-01 to SHF-17). Devices create these rows offline, so ids,
// `opened_at`, `sold_at` and `voided_at` come from the device (its server-corrected time, DEV-04) and
// `received_at` from the server. Sales and voids are append-only (hard rule 4).

const tenantId = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id);
const at = (name: string) => timestamp(name, { withTimezone: true });

/** SHF-01, BR-SHF-01: one attendant at one station, from opening to closing. */
export const shifts = pgTable(
  'shifts',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    attendantId: uuid('attendant_id').notNull(),
    /**
     * SHF-15: the name and role of whoever worked the shift, as they were when it opened. Set by the
     * server, so the device's report can name a manager or someone no longer on the staff list.
     */
    attendantName: text('attendant_name'),
    attendantRole: text('attendant_role'),
    /** BR-SHF-11: the station's mode when the shift was opened; changing the station later leaves it. */
    mode: text('mode').notNull(),
    /** open, pending_approval, closed, or reopened until an owner has corrected it (SHF-17). */
    status: text('status').notNull().default('open'),
    openedAt: at('opened_at').notNull(),
    /** BR-NUM-04: the trading day in which the shift opened. */
    tradingDay: date('trading_day').notNull(),
    createdBy: uuid('created_by').notNull(),
    deviceId: uuid('device_id'),
    receivedAt: at('received_at').notNull().defaultNow(),
    /** Set when devices no longer need a closed shift; only its download depends on this. */
    offDeviceAt: at('off_device_at'),
  },
  (table) => [
    unique('shifts_tenant_id_station_id_id_key').on(table.tenantId, table.stationId, table.id),
    foreignKey({
      name: 'shifts_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'shifts_attendant_fk',
      columns: [table.tenantId, table.attendantId],
      foreignColumns: [memberships.tenantId, memberships.userId],
    }),
    index('shifts_station_day_idx').on(table.tenantId, table.stationId, table.tradingDay),
  ],
);

/**
 * The nozzles of a shift with their opening meters (BR-SHF-03). `released_at` is set when the shift lets
 * the nozzle go (SHF-11); until then no other shift can have it (BR-SHF-01). The tank and product are
 * the nozzle's at opening, and can't change while the shift is open (SET-04).
 */
export const shiftNozzles = pgTable(
  'shift_nozzles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    shiftId: uuid('shift_id').notNull(),
    nozzleId: uuid('nozzle_id').notNull(),
    tankId: uuid('tank_id').notNull(),
    productId: uuid('product_id').notNull(),
    openingMeter: numeric('opening_meter', { precision: 14, scale: 2 }).notNull(),
    /** The nozzle's reading on the server when the shift arrived. Differs from opening_meter = mismatch. */
    previousMeter: numeric('previous_meter', { precision: 14, scale: 2 }).notNull(),
    mismatchReason: text('mismatch_reason'),
    mismatchNote: text('mismatch_note'),
    releasedAt: at('released_at'),
  },
  (table) => [
    unique('shift_nozzles_shift_nozzle_key').on(
      table.tenantId,
      table.stationId,
      table.shiftId,
      table.nozzleId,
    ),
    // ADR 0028: the nozzles of a shift, asked with every sale a phone uploads.
    index('shift_nozzles_shift_idx').on(table.tenantId, table.shiftId),
    uniqueIndex('shift_nozzles_open_key')
      .on(table.tenantId, table.nozzleId)
      .where(sql`${table.releasedAt} IS NULL`),
    foreignKey({
      name: 'shift_nozzles_shift_fk',
      columns: [table.tenantId, table.stationId, table.shiftId],
      foreignColumns: [shifts.tenantId, shifts.stationId, shifts.id],
    }),
    foreignKey({
      name: 'shift_nozzles_nozzle_fk',
      columns: [table.tenantId, table.stationId, table.nozzleId],
      foreignColumns: [nozzles.tenantId, nozzles.stationId, nozzles.id],
    }),
    foreignKey({
      name: 'shift_nozzles_tank_fk',
      columns: [table.tenantId, table.stationId, table.tankId],
      foreignColumns: [tanks.tenantId, tanks.stationId, tanks.id],
    }),
    foreignKey({
      name: 'shift_nozzles_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
  ],
);

/** SHF-03: one sale at a nozzle, as the customer was charged. Corrected by a void, never edited. */
export const fuelSales = pgTable(
  'fuel_sales',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    shiftId: uuid('shift_id').notNull(),
    nozzleId: uuid('nozzle_id').notNull(),
    productId: uuid('product_id').notNull(),
    /** What was typed, 'litres' or 'naira'; the other one was calculated. */
    enteredAs: text('entered_as').notNull(),
    quantityMilli: bigint('quantity_milli', { mode: 'bigint' }).notNull(),
    unitPriceKobo: bigint('unit_price_kobo', { mode: 'bigint' }).notNull(),
    amountKobo: bigint('amount_kobo', { mode: 'bigint' }).notNull(),
    /**
     * The server's price in force at sold_at. Differs from unit_price_kobo when the device was offline
     * through a price change; null when no price was in force.
     */
    priceInForceKobo: bigint('price_in_force_kobo', { mode: 'bigint' }),
    method: text('method').notNull(),
    reference: text('reference'),
    /** SET-06: sold on a pump marked out of service; raises an alert (SHF-14). */
    outOfService: boolean('out_of_service').notNull().default(false),
    soldAt: at('sold_at').notNull(),
    tradingDay: date('trading_day').notNull(),
    createdBy: uuid('created_by').notNull(),
    deviceId: uuid('device_id'),
    receivedAt: at('received_at').notNull().defaultNow(),
  },
  (table) => [
    unique('fuel_sales_tenant_id_station_id_id_key').on(table.tenantId, table.stationId, table.id),
    foreignKey({
      name: 'fuel_sales_shift_nozzle_fk',
      columns: [table.tenantId, table.stationId, table.shiftId, table.nozzleId],
      foreignColumns: [
        shiftNozzles.tenantId,
        shiftNozzles.stationId,
        shiftNozzles.shiftId,
        shiftNozzles.nozzleId,
      ],
    }),
    foreignKey({
      name: 'fuel_sales_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
    index('fuel_sales_shift_idx').on(table.tenantId, table.shiftId),
  ],
);

/** SHF-06: the reversing entry of a sale. At most one per sale. */
export const fuelSaleVoids = pgTable(
  'fuel_sale_voids',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    /** The sale's shift, so a device downloads it with the sale. */
    shiftId: uuid('shift_id').notNull(),
    saleId: uuid('sale_id').notNull(),
    reason: text('reason').notNull(),
    note: text('note'),
    createdBy: uuid('created_by').notNull(),
    /** The manager whose PIN allowed it; null when the attendant voided it within two minutes. */
    approvedBy: uuid('approved_by'),
    voidedAt: at('voided_at').notNull(),
    deviceId: uuid('device_id'),
    receivedAt: at('received_at').notNull().defaultNow(),
  },
  (table) => [
    unique('fuel_sale_voids_sale_key').on(table.tenantId, table.saleId),
    foreignKey({
      name: 'fuel_sale_voids_sale_fk',
      columns: [table.tenantId, table.stationId, table.saleId],
      foreignColumns: [fuelSales.tenantId, fuelSales.stationId, fuelSales.id],
    }),
    foreignKey({
      name: 'fuel_sale_voids_shift_fk',
      columns: [table.tenantId, table.stationId, table.shiftId],
      foreignColumns: [shifts.tenantId, shifts.stationId, shifts.id],
    }),
  ],
);

const shiftNozzleFk = (
  name: string,
  table: Record<'tenantId' | 'stationId' | 'shiftId' | 'nozzleId', AnyPgColumn>,
) =>
  foreignKey({
    name,
    columns: [table.tenantId, table.stationId, table.shiftId, table.nozzleId],
    foreignColumns: [
      shiftNozzles.tenantId,
      shiftNozzles.stationId,
      shiftNozzles.shiftId,
      shiftNozzles.nozzleId,
    ],
  });

/**
 * BR-SHF-05: what a nozzle's meter showed when a price changed during the shift. Append-only; the last one
 * entered for a change counts.
 */
export const shiftPriceReadings = pgTable(
  'shift_price_readings',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    shiftId: uuid('shift_id').notNull(),
    nozzleId: uuid('nozzle_id').notNull(),
    /** When the price changed. */
    effectiveAt: at('effective_at').notNull(),
    meter: numeric('meter', { precision: 14, scale: 2 }).notNull(),
    readAt: at('read_at').notNull(),
    createdBy: uuid('created_by').notNull(),
    deviceId: uuid('device_id'),
    receivedAt: at('received_at').notNull().defaultNow(),
  },
  (table) => [
    shiftNozzleFk('shift_price_readings_shift_nozzle_fk', table),
    index('shift_price_readings_shift_idx').on(table.tenantId, table.shiftId),
  ],
);

/**
 * SHF-08: fuel dispensed to test a pump. What went back to the tank was not sold. Append-only; a mistake is
 * taken back by a row that names it in reverses_id and repeats its figures.
 */
export const pumpTests = pgTable(
  'pump_tests',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    shiftId: uuid('shift_id').notNull(),
    nozzleId: uuid('nozzle_id').notNull(),
    dispensedMilli: bigint('dispensed_milli', { mode: 'bigint' }).notNull(),
    returnedMilli: bigint('returned_milli', { mode: 'bigint' }).notNull(),
    /** Who saw the test, by name as the server found them. */
    witness: text('witness').notNull(),
    /**
     * SHF-08 (ADR 0007 item 7): the member of staff of the station who saw the test, never its recorder.
     * Null on tests recorded before the rule, which named anyone.
     */
    witnessId: uuid('witness_id'),
    reversesId: uuid('reverses_id'),
    /** Why a test was taken back. */
    reason: text('reason'),
    testedAt: at('tested_at').notNull(),
    createdBy: uuid('created_by').notNull(),
    deviceId: uuid('device_id'),
    receivedAt: at('received_at').notNull().defaultNow(),
  },
  (table) => [
    unique('pump_tests_shift_key').on(table.tenantId, table.shiftId, table.nozzleId, table.id),
    unique('pump_tests_reverses_key').on(table.tenantId, table.reversesId),
    shiftNozzleFk('pump_tests_shift_nozzle_fk', table),
    foreignKey({
      name: 'pump_tests_reverses_fk',
      columns: [table.tenantId, table.shiftId, table.nozzleId, table.reversesId],
      foreignColumns: [table.tenantId, table.shiftId, table.nozzleId, table.id],
    }),
  ],
);

/**
 * SHF-09: a shift's closing: when, and what the meters say was sold. Append-only; a corrected shift gets
 * another version (SHF-17), and the highest one counts.
 */
export const shiftClosings = pgTable(
  'shift_closings',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    shiftId: uuid('shift_id').notNull(),
    version: integer('version').notNull(),
    closedAt: at('closed_at').notNull(),
    /** BR-SHF-04. */
    expectedSalesKobo: bigint('expected_sales_kobo', { mode: 'bigint' }).notNull(),
    /** BR-SHF-05: an interim reading was entered late. */
    latePriceReading: boolean('late_price_reading').notNull().default(false),
    createdBy: uuid('created_by').notNull(),
    deviceId: uuid('device_id'),
    receivedAt: at('received_at').notNull().defaultNow(),
  },
  (table) => [
    unique('shift_closings_version_key').on(table.tenantId, table.shiftId, table.version),
    unique('shift_closings_tenant_id_station_id_id_key').on(
      table.tenantId,
      table.stationId,
      table.shiftId,
      table.id,
    ),
    foreignKey({
      name: 'shift_closings_shift_fk',
      columns: [table.tenantId, table.stationId, table.shiftId],
      foreignColumns: [shifts.tenantId, shifts.stationId, shifts.id],
    }),
  ],
);

/**
 * BR-SHF-02, BR-SHF-04: what each nozzle sold in a closing, one row per price. The last row's end_meter is
 * the nozzle's closing meter.
 */
export const shiftClosingSegments = pgTable(
  'shift_closing_segments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    shiftId: uuid('shift_id').notNull(),
    closingId: uuid('closing_id').notNull(),
    nozzleId: uuid('nozzle_id').notNull(),
    /** 0 from the opening; one more for each price change. */
    segment: integer('segment').notNull(),
    startsAt: at('starts_at').notNull(),
    /** The nozzle's opening meter in this closing; a correction may change it (SHF-17). Null before 0022. */
    openingMeter: numeric('opening_meter', { precision: 14, scale: 2 }),
    priceKobo: bigint('price_kobo', { mode: 'bigint' }).notNull(),
    endMeter: numeric('end_meter', { precision: 14, scale: 2 }).notNull(),
    /** SHF-08: pumped for a test and poured back. */
    returnedMilli: bigint('returned_milli', { mode: 'bigint' }).notNull(),
    soldMilli: bigint('sold_milli', { mode: 'bigint' }).notNull(),
    valueKobo: bigint('value_kobo', { mode: 'bigint' }).notNull(),
    /** BR-SHF-05: the reading that starts this segment was entered late. */
    estimated: boolean('estimated').notNull().default(false),
  },
  (table) => [
    unique('shift_closing_segments_key').on(
      table.tenantId,
      table.closingId,
      table.nozzleId,
      table.segment,
    ),
    foreignKey({
      name: 'shift_closing_segments_closing_fk',
      columns: [table.tenantId, table.stationId, table.shiftId, table.closingId],
      foreignColumns: [
        shiftClosings.tenantId,
        shiftClosings.stationId,
        shiftClosings.shiftId,
        shiftClosings.id,
      ],
    }),
    foreignKey({
      name: 'shift_closing_segments_nozzle_fk',
      columns: [table.tenantId, table.stationId, table.shiftId, table.nozzleId],
      foreignColumns: [
        shiftNozzles.tenantId,
        shiftNozzles.stationId,
        shiftNozzles.shiftId,
        shiftNozzles.nozzleId,
      ],
    }),
    // ADR 0028: the segments of a few shifts, without reading every segment of the business.
    index('shift_closing_segments_shift_idx').on(table.tenantId, table.shiftId),
  ],
);

/**
 * SHF-10, SHF-12: the cash declared for a closing. The first one has the closing's own id, because a device
 * makes both at once; a recount after a rejection adds another and leaves the first as it was.
 */
export const shiftDeclarations = pgTable(
  'shift_declarations',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    shiftId: uuid('shift_id').notNull(),
    closingId: uuid('closing_id').notNull(),
    attempt: integer('attempt').notNull(),
    /** BR-SHF-06: from the recorded sales, or in totals mode as entered (SHF-07). */
    cardKobo: bigint('card_kobo', { mode: 'bigint' }).notNull(),
    transferKobo: bigint('transfer_kobo', { mode: 'bigint' }).notNull(),
    expectedSalesKobo: bigint('expected_sales_kobo', { mode: 'bigint' }).notNull(),
    expectedCashKobo: bigint('expected_cash_kobo', { mode: 'bigint' }).notNull(),
    /** POS-12: the cash of the attendant's forecourt mart sales, in the expected cash on its own line. */
    martCashKobo: bigint('mart_cash_kobo', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    /** EXP1-03: approved expenses paid from the shift's cash, on their own line. */
    pettyCashKobo: bigint('petty_cash_kobo', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    declaredCashKobo: bigint('declared_cash_kobo', { mode: 'bigint' }).notNull(),
    /** SHF-10: how many of each note and the coins in kobo, when counted that way. */
    cashCount: jsonb('cash_count'),
    /** BR-SHF-07. */
    varianceKobo: bigint('variance_kobo', { mode: 'bigint' }).notNull(),
    /** BR-SHF-08: who had to accept it under the settings of that moment. */
    band: text('band').notNull(),
    declaredAt: at('declared_at').notNull(),
    createdBy: uuid('created_by').notNull(),
    deviceId: uuid('device_id'),
    receivedAt: at('received_at').notNull().defaultNow(),
  },
  (table) => [
    unique('shift_declarations_attempt_key').on(table.tenantId, table.closingId, table.attempt),
    unique('shift_declarations_tenant_id_station_id_id_key').on(
      table.tenantId,
      table.stationId,
      table.shiftId,
      table.id,
    ),
    foreignKey({
      name: 'shift_declarations_closing_fk',
      columns: [table.tenantId, table.stationId, table.shiftId, table.closingId],
      foreignColumns: [
        shiftClosings.tenantId,
        shiftClosings.stationId,
        shiftClosings.shiftId,
        shiftClosings.id,
      ],
    }),
  ],
);

/** SHF-12: a variance accepted or sent back, with who, why and when. At most one per declaration. */
export const shiftDecisions = pgTable(
  'shift_decisions',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    shiftId: uuid('shift_id').notNull(),
    declarationId: uuid('declaration_id').notNull(),
    decision: text('decision').notNull(),
    comment: text('comment').notNull(),
    /** BR-APR-04: an owner accepted a variance of their own. */
    selfApproved: boolean('self_approved').notNull().default(false),
    decidedBy: uuid('decided_by').notNull(),
    /** Their name at that moment, for the report on a device (SHF-15), which can't download `users`. */
    decidedByName: text('decided_by_name'),
    decidedAt: at('decided_at').notNull(),
    /** null when decided in the back office. */
    deviceId: uuid('device_id'),
    receivedAt: at('received_at').notNull().defaultNow(),
  },
  (table) => [
    unique('shift_decisions_declaration_key').on(table.tenantId, table.declarationId),
    foreignKey({
      name: 'shift_decisions_declaration_fk',
      columns: [table.tenantId, table.stationId, table.shiftId, table.declarationId],
      foreignColumns: [
        shiftDeclarations.tenantId,
        shiftDeclarations.stationId,
        shiftDeclarations.shiftId,
        shiftDeclarations.id,
      ],
    }),
  ],
);

/**
 * SHF-17, BR-SHF-12: an owner opened a closed shift again to correct it. closing_id is the version that
 * was wrong; its correction is the next one. Append-only.
 */
export const shiftReopenings = pgTable(
  'shift_reopenings',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    shiftId: uuid('shift_id').notNull(),
    closingId: uuid('closing_id').notNull(),
    reason: text('reason').notNull(),
    reopenedBy: uuid('reopened_by').notNull(),
    reopenedAt: at('reopened_at').notNull().defaultNow(),
  },
  (table) => [
    unique('shift_reopenings_closing_key').on(table.tenantId, table.closingId),
    foreignKey({
      name: 'shift_reopenings_closing_fk',
      columns: [table.tenantId, table.stationId, table.shiftId, table.closingId],
      foreignColumns: [
        shiftClosings.tenantId,
        shiftClosings.stationId,
        shiftClosings.shiftId,
        shiftClosings.id,
      ],
    }),
  ],
);

/**
 * SHF-13, BR-SHF-09: the day's card total as one card terminal prints it. Append-only; the last total entered
 * for a label counts, and a wrong label is put right by entering 0 for it.
 */
export const terminalTotals = pgTable(
  'terminal_totals',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    tradingDay: date('trading_day').notNull(),
    /** The shift this terminal was used in; null when it served the whole station that day. */
    shiftId: uuid('shift_id'),
    label: text('label').notNull(),
    totalKobo: bigint('total_kobo', { mode: 'bigint' }).notNull(),
    /** PRD-GAPS No. 10 (ADR 0038): why it replaces an earlier total. */
    reason: text('reason'),
    enteredAt: at('entered_at').notNull(),
    createdBy: uuid('created_by').notNull(),
    /** null when entered in the back office. */
    deviceId: uuid('device_id'),
    receivedAt: at('received_at').notNull().defaultNow(),
    /** Set when devices no longer need it; only its download depends on this. */
    offDeviceAt: at('off_device_at'),
  },
  (table) => [
    foreignKey({
      name: 'terminal_totals_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'terminal_totals_shift_fk',
      columns: [table.tenantId, table.stationId, table.shiftId],
      foreignColumns: [shifts.tenantId, shifts.stationId, shifts.id],
    }),
    index('terminal_totals_station_day_idx').on(table.tenantId, table.stationId, table.tradingDay),
  ],
);

/**
 * The names a station's devices offer when a manager opens a shift for an attendant (SHF-01). Kept by
 * triggers on role_assignments and memberships (migration 0018); nothing else writes it. Devices can't
 * download `users`, which belongs to no tenant.
 */
export const stationAttendants = pgTable(
  'station_attendants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    userId: uuid('user_id').notNull(),
    name: text('name').notNull(),
  },
  (table) => [
    unique('station_attendants_key').on(table.tenantId, table.stationId, table.userId),
    foreignKey({
      name: 'station_attendants_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'station_attendants_membership_fk',
      columns: [table.tenantId, table.userId],
      foreignColumns: [memberships.tenantId, memberships.userId],
    }),
  ],
);
