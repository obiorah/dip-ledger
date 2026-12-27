// WET-01 to WET-13: what the wet-stock screens write on the device (spread into sync/writable.ts). The server
// takes the contracts' columns (@dip-ledger/contracts wet-stock.ts); the rest only show the record until
// it syncs, and the server sets its own.

export const WET_STOCK_WRITABLE: Readonly<Record<string, readonly string[]>> = {
  dips: ['tank_id', 'purpose', 'dip_mm', 'water_mm', 'volume_milli', 'dipped_at', 'trading_day'],
};

export const WET_STOCK_SHOWN_UNTIL_SYNCED: Readonly<Record<string, readonly string[]>> = {
  // BR-WET-01: the litres are the phone's preview; the server works them out again from its chart.
  dips: ['volume_milli', 'dipped_at', 'trading_day'],
};
