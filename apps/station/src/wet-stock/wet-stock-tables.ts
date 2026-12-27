import { column, Table } from '@powersync/react-native';

// WET-01 to WET-13 (P1.4): the wet-stock stream in infra/powersync/sync-config.yaml. Quantities are read back
// as text, so they never pass through a floating-point number (BR-NUM-01). Spread into sync/powersync.ts;
// each table this app writes is in wet-stock-writable.ts, with its upload handler in apps/api.

/** WET-01: dips of the station's tanks, the server's and this device's own until they sync. */
const dips = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    tank_id: column.text,
    purpose: column.text,
    dip_mm: column.integer,
    water_mm: column.integer,
    volume_milli: column.text,
    dipped_at: column.text,
    trading_day: column.text,
    created_by: column.text,
  },
  { indexes: { tank_day: ['tank_id', 'trading_day'] }, trackMetadata: true },
);

/**
 * WET-03, WET-06: deliveries, the server's and this device's own until they sync. The tanks, meters and
 * costs go up with the row as JSON and costs never come back down (they are for owners and accountants).
 */
const deliveries = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    product_id: column.text,
    depot: column.text,
    supplier: column.text,
    waybill_no: column.text,
    truck_no: column.text,
    driver_name: column.text,
    seal_numbers: column.text,
    waybill_milli: column.text,
    received_milli: column.text,
    short_milli: column.text,
    claim_note: column.text,
    discharge_started_at: column.text,
    discharge_ended_at: column.text,
    trading_day: column.text,
    created_by: column.text,
    // Sent with the row only.
    tanks: column.text,
    product_cost_per_unit_kobo: column.text,
    freight_kobo: column.text,
    other_costs_kobo: column.text,
  },
  { trackMetadata: true },
);
const delivery_tanks = new Table({
  tenant_id: column.text,
  station_id: column.text,
  delivery_id: column.text,
  tank_id: column.text,
  before_dip_id: column.text,
  after_dip_id: column.text,
  nothing_sold: column.integer,
  sold_during_milli: column.text,
  received_milli: column.text,
});
const delivery_meter_readings = new Table({
  tenant_id: column.text,
  station_id: column.text,
  delivery_id: column.text,
  tank_id: column.text,
  nozzle_id: column.text,
  before_meter: column.text,
  after_meter: column.text,
});

/**
 * WET-03: the delivery being received, on this device only. A truck takes 30 to 60 minutes to discharge and
 * the app locks after 5 idle minutes, so the waybill and the dips before are kept here until it is confirmed.
 */
const delivery_drafts = new Table(
  { draft: column.text, updated_at: column.text },
  { localOnly: true },
);

/**
 * WET-13: transfers sent from this station, and those sent to it, the server's and this device's own until
 * they sync. The litres are the sending tank's dips; the server works them out again.
 */
const tank_transfers = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    from_tank_id: column.text,
    to_station_id: column.text,
    to_tank_id: column.text,
    product_id: column.text,
    before_dip_id: column.text,
    after_dip_id: column.text,
    sent_milli: column.text,
    truck_no: column.text,
    driver_name: column.text,
    sent_at: column.text,
    trading_day: column.text,
  },
  { trackMetadata: true },
);

/** WET-13: arrivals of transfers sent to this station, with its tank's dips before and after. */
const tank_transfer_arrivals = new Table(
  {
    tenant_id: column.text,
    station_id: column.text,
    transfer_id: column.text,
    before_dip_id: column.text,
    after_dip_id: column.text,
    received_milli: column.text,
    arrived_at: column.text,
    trading_day: column.text,
  },
  { trackMetadata: true },
);

/** WET-13: the business's stations and tanks a transfer can go to, or come from (names only). */
const transfer_stations = new Table({ tenant_id: column.text, name: column.text });
const transfer_tanks = new Table({
  tenant_id: column.text,
  station_id: column.text,
  product_id: column.text,
  name: column.text,
});

export const WET_STOCK_TABLES = {
  dips,
  deliveries,
  delivery_tanks,
  delivery_meter_readings,
  delivery_drafts,
  tank_transfers,
  tank_transfer_arrivals,
  transfer_stations,
  transfer_tanks,
};
