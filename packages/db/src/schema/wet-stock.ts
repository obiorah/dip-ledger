import {
  bigint,
  boolean,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { nozzles, products, tanks } from './setup.js';
import { stations } from './staff.js';
import { tenants } from './tenants.js';

// P1.4 wet stock and deliveries (WET-01 to WET-13, BR-WET-01 to BR-WET-07). Devices create dips,
// deliveries and transfers offline, so their ids and times come from the device and `received_at` from the
// server. Every table here is append-only (hard rule 4): a dip taken again is a new row and the latest
// counts, a later cost is a new row, a claim closes by an event, and the tank ledger corrects itself by
// reversing entries. `off_device_at` only says whether devices still download a row.
//
// Stock figures are thousandths of the product's unit (`_milli`): millilitres, or grams for LPG in kg.
// The daily reconciliation and the weighted average cost are not stored: they are worked out from these
// rows when read (packages/domain wet-stock.ts), so a reopened shift or a late cost changes them without
// editing anything.

const tenantId = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id);
const at = (name: string) => timestamp(name, { withTimezone: true });
const milli = (name: string) => bigint(name, { mode: 'bigint' });
const kobo = (name: string) => bigint(name, { mode: 'bigint' });

/** What a dip was taken for. Opening and closing dips make the day (WET-02, BR-WET-02). */
export const DIP_PURPOSES = [
  'opening',
  'closing',
  'check',
  'delivery_before',
  'delivery_after',
  'transfer_before',
  'transfer_after',
] as const;

/**
 * WET-01, BR-WET-01: a dip in millimetres and its volume from the tank's chart, worked out again by the
 * server. Taken again, it is a new row; the latest of a tank, day and purpose counts.
 */
export const dips = pgTable(
  'dips',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    tankId: uuid('tank_id').notNull(),
    purpose: text('purpose').notNull(),
    dipMm: integer('dip_mm').notNull(),
    /** WET-01: optional. Kept, never taken off the volume (TODO(PRD-GAP) in wet-stock.ts). */
    waterMm: integer('water_mm'),
    volumeMilli: milli('volume_milli').notNull(),
    dippedAt: at('dipped_at').notNull(),
    /** BR-NUM-04: the trading day of `dipped_at`. */
    tradingDay: date('trading_day').notNull(),
    createdBy: uuid('created_by').notNull(),
    deviceId: uuid('device_id'),
    receivedAt: at('received_at').notNull().defaultNow(),
    offDeviceAt: at('off_device_at'),
  },
  (table) => [
    unique('dips_tenant_id_station_id_id_key').on(table.tenantId, table.stationId, table.id),
    foreignKey({
      name: 'dips_tank_fk',
      columns: [table.tenantId, table.stationId, table.tankId],
      foreignColumns: [tanks.tenantId, tanks.stationId, tanks.id],
    }),
    index('dips_tank_day_idx').on(table.tenantId, table.tankId, table.tradingDay),
  ],
);

/** WET-03, WET-06: a truck's delivery, as the waybill says and as the dips measured it. */
export const deliveries = pgTable(
  'deliveries',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    productId: uuid('product_id').notNull(),
    /** TODO(PRD-GAP): there is no list of depots or suppliers yet; names as typed. */
    depot: text('depot').notNull(),
    supplier: text('supplier').notNull(),
    waybillNo: text('waybill_no').notNull(),
    truckNo: text('truck_no').notNull(),
    driverName: text('driver_name').notNull(),
    sealNumbers: text('seal_numbers'),
    waybillMilli: milli('waybill_milli').notNull(),
    /** BR-WET-04, worked out by the server over the delivery's tanks. */
    receivedMilli: milli('received_milli').notNull(),
    shortMilli: milli('short_milli').notNull(),
    /** WET-04: asked for when the short delivery is above the tolerance. */
    claimNote: text('claim_note'),
    dischargeStartedAt: at('discharge_started_at').notNull(),
    dischargeEndedAt: at('discharge_ended_at').notNull(),
    tradingDay: date('trading_day').notNull(),
    createdBy: uuid('created_by').notNull(),
    deviceId: uuid('device_id'),
    receivedAt: at('received_at').notNull().defaultNow(),
    offDeviceAt: at('off_device_at'),
  },
  (table) => [
    unique('deliveries_tenant_id_station_id_id_key').on(table.tenantId, table.stationId, table.id),
    foreignKey({
      name: 'deliveries_station_fk',
      columns: [table.tenantId, table.stationId],
      foreignColumns: [stations.tenantId, stations.id],
    }),
    foreignKey({
      name: 'deliveries_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
    index('deliveries_station_day_idx').on(table.tenantId, table.stationId, table.tradingDay),
  ],
);

/** WET-03, BR-WET-04: one tank a delivery went into, with its dips before and after. */
export const deliveryTanks = pgTable(
  'delivery_tanks',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    deliveryId: uuid('delivery_id').notNull(),
    tankId: uuid('tank_id').notNull(),
    beforeDipId: uuid('before_dip_id').notNull(),
    afterDipId: uuid('after_dip_id').notNull(),
    /** TODO(PRD-GAP) default: "Nothing was sold" instead of the nozzle meters before and after. */
    nothingSold: boolean('nothing_sold').notNull(),
    soldDuringMilli: milli('sold_during_milli').notNull(),
    receivedMilli: milli('received_milli').notNull(),
  },
  (table) => [
    unique('delivery_tanks_tank_key').on(table.tenantId, table.deliveryId, table.tankId),
    unique('delivery_tanks_tenant_id_station_id_delivery_id_tank_id_key').on(
      table.tenantId,
      table.stationId,
      table.deliveryId,
      table.tankId,
    ),
    foreignKey({
      name: 'delivery_tanks_delivery_fk',
      columns: [table.tenantId, table.stationId, table.deliveryId],
      foreignColumns: [deliveries.tenantId, deliveries.stationId, deliveries.id],
    }),
    foreignKey({
      name: 'delivery_tanks_tank_fk',
      columns: [table.tenantId, table.stationId, table.tankId],
      foreignColumns: [tanks.tenantId, tanks.stationId, tanks.id],
    }),
    foreignKey({
      name: 'delivery_tanks_before_dip_fk',
      columns: [table.tenantId, table.stationId, table.beforeDipId],
      foreignColumns: [dips.tenantId, dips.stationId, dips.id],
    }),
    foreignKey({
      name: 'delivery_tanks_after_dip_fk',
      columns: [table.tenantId, table.stationId, table.afterDipId],
      foreignColumns: [dips.tenantId, dips.stationId, dips.id],
    }),
  ],
);

/** BR-WET-04: a nozzle of the tank, read before and after the discharge to count what it sold meanwhile. */
export const deliveryMeterReadings = pgTable(
  'delivery_meter_readings',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    deliveryId: uuid('delivery_id').notNull(),
    tankId: uuid('tank_id').notNull(),
    nozzleId: uuid('nozzle_id').notNull(),
    beforeMeter: numeric('before_meter', { precision: 14, scale: 2 }).notNull(),
    afterMeter: numeric('after_meter', { precision: 14, scale: 2 }).notNull(),
  },
  (table) => [
    unique('delivery_meter_readings_nozzle_key').on(
      table.tenantId,
      table.deliveryId,
      table.nozzleId,
    ),
    foreignKey({
      name: 'delivery_meter_readings_tank_fk',
      columns: [table.tenantId, table.stationId, table.deliveryId, table.tankId],
      foreignColumns: [
        deliveryTanks.tenantId,
        deliveryTanks.stationId,
        deliveryTanks.deliveryId,
        deliveryTanks.tankId,
      ],
    }),
    foreignKey({
      name: 'delivery_meter_readings_nozzle_fk',
      columns: [table.tenantId, table.stationId, table.nozzleId],
      foreignColumns: [nozzles.tenantId, nozzles.stationId, nozzles.id],
    }),
  ],
);

/**
 * WET-03, WET-06, BR-WET-06: a delivery's costs. Entered while receiving or later on the web; a later
 * entry replaces the figures and the latest counts. Litres are never here, so a cost never changes them.
 */
export const deliveryCosts = pgTable(
  'delivery_costs',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    deliveryId: uuid('delivery_id').notNull(),
    /** Per whole litre or kg. */
    productCostPerUnitKobo: kobo('product_cost_per_unit_kobo').notNull(),
    freightKobo: kobo('freight_kobo').notNull(),
    otherCostsKobo: kobo('other_costs_kobo').notNull(),
    note: text('note'),
    enteredBy: uuid('entered_by').notNull(),
    enteredAt: at('entered_at').notNull(),
    deviceId: uuid('device_id'),
    receivedAt: at('received_at').notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'delivery_costs_delivery_fk',
      columns: [table.tenantId, table.stationId, table.deliveryId],
      foreignColumns: [deliveries.tenantId, deliveries.stationId, deliveries.id],
    }),
    index('delivery_costs_delivery_idx').on(table.tenantId, table.deliveryId),
  ],
);

/** WET-04: a short-delivery claim. It is open until an event settles it or writes it off. */
export const deliveryClaims = pgTable(
  'delivery_claims',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    deliveryId: uuid('delivery_id').notNull(),
    shortMilli: milli('short_milli').notNull(),
    note: text('note').notNull(),
    openedAt: at('opened_at').notNull(),
    createdBy: uuid('created_by').notNull(),
  },
  (table) => [
    unique('delivery_claims_delivery_key').on(table.tenantId, table.deliveryId),
    unique('delivery_claims_tenant_id_id_key').on(table.tenantId, table.id),
    foreignKey({
      name: 'delivery_claims_delivery_fk',
      columns: [table.tenantId, table.stationId, table.deliveryId],
      foreignColumns: [deliveries.tenantId, deliveries.stationId, deliveries.id],
    }),
  ],
);

/** WET-04: how a claim ended, settled or written off. Once only. */
export const deliveryClaimEvents = pgTable(
  'delivery_claim_events',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    claimId: uuid('claim_id').notNull(),
    status: text('status').notNull(),
    /** What the supplier paid or credited, when settled. */
    amountKobo: kobo('amount_kobo'),
    note: text('note').notNull(),
    decidedBy: uuid('decided_by').notNull(),
    decidedAt: at('decided_at').notNull().defaultNow(),
  },
  (table) => [
    unique('delivery_claim_events_claim_key').on(table.tenantId, table.claimId),
    foreignKey({
      name: 'delivery_claim_events_claim_fk',
      columns: [table.tenantId, table.claimId],
      foreignColumns: [deliveryClaims.tenantId, deliveryClaims.id],
    }),
  ],
);

/**
 * WET-13: fuel sent from one tank to another of the same product, at the same station or another of the
 * business. TODO(PRD-GAP) default: recorded at the sending station; it leaves the sending tank then and
 * enters the receiving one when its arrival is recorded.
 */
export const tankTransfers = pgTable(
  'tank_transfers',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    /** The sending station. */
    stationId: uuid('station_id').notNull(),
    fromTankId: uuid('from_tank_id').notNull(),
    toStationId: uuid('to_station_id').notNull(),
    toTankId: uuid('to_tank_id').notNull(),
    productId: uuid('product_id').notNull(),
    beforeDipId: uuid('before_dip_id').notNull(),
    afterDipId: uuid('after_dip_id').notNull(),
    /** Before − after at the sending tank. */
    sentMilli: milli('sent_milli').notNull(),
    /** By road only. */
    truckNo: text('truck_no'),
    driverName: text('driver_name'),
    sentAt: at('sent_at').notNull(),
    tradingDay: date('trading_day').notNull(),
    createdBy: uuid('created_by').notNull(),
    deviceId: uuid('device_id'),
    receivedAt: at('received_at').notNull().defaultNow(),
    offDeviceAt: at('off_device_at'),
  },
  (table) => [
    unique('tank_transfers_tenant_id_id_key').on(table.tenantId, table.id),
    foreignKey({
      name: 'tank_transfers_from_tank_fk',
      columns: [table.tenantId, table.stationId, table.fromTankId],
      foreignColumns: [tanks.tenantId, tanks.stationId, tanks.id],
    }),
    foreignKey({
      name: 'tank_transfers_to_tank_fk',
      columns: [table.tenantId, table.toStationId, table.toTankId],
      foreignColumns: [tanks.tenantId, tanks.stationId, tanks.id],
    }),
    foreignKey({
      name: 'tank_transfers_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
    foreignKey({
      name: 'tank_transfers_before_dip_fk',
      columns: [table.tenantId, table.stationId, table.beforeDipId],
      foreignColumns: [dips.tenantId, dips.stationId, dips.id],
    }),
    foreignKey({
      name: 'tank_transfers_after_dip_fk',
      columns: [table.tenantId, table.stationId, table.afterDipId],
      foreignColumns: [dips.tenantId, dips.stationId, dips.id],
    }),
  ],
);

/** WET-13: a transfer's arrival, with the receiving tank's dips. Once per transfer. */
export const tankTransferArrivals = pgTable(
  'tank_transfer_arrivals',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    /** The receiving station. */
    stationId: uuid('station_id').notNull(),
    transferId: uuid('transfer_id').notNull(),
    beforeDipId: uuid('before_dip_id').notNull(),
    afterDipId: uuid('after_dip_id').notNull(),
    receivedMilli: milli('received_milli').notNull(),
    arrivedAt: at('arrived_at').notNull(),
    tradingDay: date('trading_day').notNull(),
    createdBy: uuid('created_by').notNull(),
    deviceId: uuid('device_id'),
    receivedAt: at('received_at').notNull().defaultNow(),
  },
  (table) => [
    unique('tank_transfer_arrivals_transfer_key').on(table.tenantId, table.transferId),
    foreignKey({
      name: 'tank_transfer_arrivals_transfer_fk',
      columns: [table.tenantId, table.transferId],
      foreignColumns: [tankTransfers.tenantId, tankTransfers.id],
    }),
    foreignKey({
      name: 'tank_transfer_arrivals_before_dip_fk',
      columns: [table.tenantId, table.stationId, table.beforeDipId],
      foreignColumns: [dips.tenantId, dips.stationId, dips.id],
    }),
    foreignKey({
      name: 'tank_transfer_arrivals_after_dip_fk',
      columns: [table.tenantId, table.stationId, table.afterDipId],
      foreignColumns: [dips.tenantId, dips.stationId, dips.id],
    }),
  ],
);

/** What moved a tank's book stock, and what it came from. */
export const TANK_LEDGER_SOURCES = [
  'shift_closing',
  'shift_reopening',
  'delivery',
  'transfer',
  'transfer_arrival',
] as const;

/**
 * BR-WET-02, BR-WET-07: every change of a tank's book stock, signed (sales and transfers out below zero).
 * Sales post by shift closing; a reopened shift (SHF-17) reverses its earlier closing's entries and posts the
 * new closing's in the same transaction. Never updated or deleted; stock is the sum.
 */
export const tankLedger = pgTable(
  'tank_ledger',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    stationId: uuid('station_id').notNull(),
    tankId: uuid('tank_id').notNull(),
    productId: uuid('product_id').notNull(),
    /** sale, delivery, transfer_out, transfer_in or reversal (domain TANK_LEDGER_TYPES). */
    entryType: text('entry_type').notNull(),
    quantityMilli: milli('quantity_milli').notNull(),
    /** The trading day the movement counts in: a shift's own trading day for its sales. */
    tradingDay: date('trading_day').notNull(),
    occurredAt: at('occurred_at').notNull(),
    sourceType: text('source_type').notNull(),
    sourceId: uuid('source_id').notNull(),
    /** The shift closing version a sale came from, so a reopening knows what to reverse. */
    closingVersion: integer('closing_version'),
    reversesId: uuid('reverses_id'),
    postedAt: at('posted_at').notNull().defaultNow(),
  },
  (table) => [
    unique('tank_ledger_source_key').on(
      table.tenantId,
      table.sourceType,
      table.sourceId,
      table.tankId,
      table.entryType,
    ),
    unique('tank_ledger_reverses_key').on(table.tenantId, table.reversesId),
    unique('tank_ledger_tenant_id_tank_id_id_key').on(table.tenantId, table.tankId, table.id),
    foreignKey({
      name: 'tank_ledger_tank_fk',
      columns: [table.tenantId, table.stationId, table.tankId],
      foreignColumns: [tanks.tenantId, tanks.stationId, tanks.id],
    }),
    foreignKey({
      name: 'tank_ledger_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
    foreignKey({
      name: 'tank_ledger_reverses_fk',
      columns: [table.tenantId, table.tankId, table.reversesId],
      foreignColumns: [table.tenantId, table.tankId, table.id],
    }),
    index('tank_ledger_tank_day_idx').on(table.tenantId, table.tankId, table.tradingDay),
  ],
);

/**
 * WET-09, BR-WET-03: a product's tolerance in the business, or a tank's own (`tank_id` set). In basis points.
 * Changed by a new row; the latest counts.
 */
export const wetstockTolerances = pgTable(
  'wetstock_tolerances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    productId: uuid('product_id').notNull(),
    stationId: uuid('station_id'),
    tankId: uuid('tank_id'),
    toleranceBp: integer('tolerance_bp').notNull(),
    setBy: uuid('set_by').notNull(),
    setAt: at('set_at').notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'wetstock_tolerances_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }),
    foreignKey({
      name: 'wetstock_tolerances_tank_fk',
      columns: [table.tenantId, table.stationId, table.tankId],
      foreignColumns: [tanks.tenantId, tanks.stationId, tanks.id],
    }),
    index('wetstock_tolerances_product_idx').on(table.tenantId, table.productId),
  ],
);
