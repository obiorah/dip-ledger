// WET-01 to WET-13: what the wet-stock screens write on the device (spread into sync/writable.ts). The server
// takes the contracts' columns (@dip-ledger/contracts wet-stock.ts); the rest only show the record until
// it syncs, and the server sets its own.

export const WET_STOCK_WRITABLE: Readonly<Record<string, readonly string[]>> = {
  dips: ['tank_id', 'purpose', 'dip_mm', 'water_mm', 'volume_milli', 'dipped_at', 'trading_day'],
  deliveries: [
    'product_id',
    'depot',
    'supplier',
    'waybill_no',
    'truck_no',
    'driver_name',
    'seal_numbers',
    'waybill_milli',
    'discharge_started_at',
    'discharge_ended_at',
    'claim_note',
    'product_cost_per_unit_kobo',
    'freight_kobo',
    'other_costs_kobo',
    'tanks',
    'received_milli',
    'short_milli',
    'trading_day',
  ],
  tank_transfers: [
    'from_tank_id',
    'to_station_id',
    'to_tank_id',
    'before_dip_id',
    'after_dip_id',
    'truck_no',
    'driver_name',
    'sent_at',
    'product_id',
    'sent_milli',
    'trading_day',
  ],
  tank_transfer_arrivals: [
    'transfer_id',
    'before_dip_id',
    'after_dip_id',
    'arrived_at',
    'received_milli',
    'trading_day',
  ],
};

export const WET_STOCK_SHOWN_UNTIL_SYNCED: Readonly<Record<string, readonly string[]>> = {
  // BR-WET-01: the litres are the phone's preview; the server works them out again from its chart.
  dips: ['volume_milli', 'dipped_at', 'trading_day'],
  // BR-WET-04: the phone's preview; the server works them out again from its dips.
  deliveries: ['received_milli', 'short_milli', 'trading_day'],
  // WET-13: the phone's preview; the server works them out again from its dips.
  tank_transfers: ['product_id', 'sent_milli', 'trading_day'],
  tank_transfer_arrivals: ['received_milli', 'trading_day'],
};
