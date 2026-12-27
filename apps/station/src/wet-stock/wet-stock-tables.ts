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

export const WET_STOCK_TABLES = { dips };
