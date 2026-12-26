// PLT-01 cross-tenant suite for wet stock and deliveries (WET-01 to WET-13). Every table is append-only for
// the battery: app_user's UPDATE of tenant_id and its DELETE are both refused.
import { randomUUID } from 'node:crypto';
import type { AdminClient } from '@dip-ledger/db/testing';
import type { TableFixture, TenantRefs } from './fixtures.js';

/** Two dips, a delivery into the ref tank with a claim, a second tank and a transfer into it. */
export interface WetStockRefs {
  secondTankId: string;
  beforeDipId: string;
  afterDipId: string;
  deliveryId: string;
  /** A delivery with no claim yet, for the delivery_claims fixture row (one claim per delivery). */
  spareDeliveryId: string;
  claimId: string;
  transferId: string;
}

function wet(refs: TenantRefs | undefined): TenantRefs & { wetStock: WetStockRefs } {
  if (!refs?.wetStock)
    throw new Error('This fixture needs the wet-stock refs from createWetStockRefs');
  return refs as TenantRefs & { wetStock: WetStockRefs };
}

const DAY = '2026-12-19';

const dipRow = (tenantId: string, refs: TenantRefs, id: string, tankId: string, mm: number) => ({
  id,
  tenant_id: tenantId,
  station_id: refs.stationId,
  tank_id: tankId,
  purpose: 'check',
  dip_mm: mm,
  volume_milli: String(mm * 10_000),
  dipped_at: '2026-12-19T06:30:00Z',
  trading_day: DAY,
  created_by: refs.userId,
  device_id: refs.deviceId,
});

const deliveryRow = (tenantId: string, refs: TenantRefs, id: string) => ({
  id,
  tenant_id: tenantId,
  station_id: refs.stationId,
  product_id: refs.fuelProductId,
  depot: 'Apapa',
  supplier: 'Battery supplier',
  waybill_no: `WB-${id.slice(0, 8)}`,
  truck_no: 'LAG-123-XY',
  driver_name: 'Battery driver',
  waybill_milli: '10000000',
  received_milli: '9900000',
  short_milli: '100000',
  discharge_started_at: '2026-12-19T09:00:00Z',
  discharge_ended_at: '2026-12-19T09:40:00Z',
  trading_day: DAY,
  created_by: refs.userId,
  device_id: refs.deviceId,
});

const transferRow = (
  tenantId: string,
  refs: TenantRefs & { wetStock: WetStockRefs },
  id: string,
) => ({
  id,
  tenant_id: tenantId,
  station_id: refs.stationId,
  from_tank_id: refs.tankId,
  to_station_id: refs.stationId,
  to_tank_id: refs.wetStock.secondTankId,
  product_id: refs.fuelProductId,
  before_dip_id: refs.wetStock.beforeDipId,
  after_dip_id: refs.wetStock.afterDipId,
  sent_milli: '500000',
  sent_at: '2026-12-19T12:00:00Z',
  trading_day: DAY,
  created_by: refs.userId,
  device_id: refs.deviceId,
});

export const WET_STOCK_FIXTURES: Record<string, TableFixture> = {
  dips: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => dipRow(tenantId, wet(refs), randomUUID(), wet(refs).tankId, 120),
  },
  deliveries: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => deliveryRow(tenantId, wet(refs), randomUUID()),
  },
  delivery_tanks: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: wet(refs).stationId,
      delivery_id: wet(refs).wetStock.deliveryId,
      // The ref delivery has no tank yet, and a tank goes into a delivery once.
      tank_id: wet(refs).wetStock.secondTankId,
      before_dip_id: wet(refs).wetStock.beforeDipId,
      after_dip_id: wet(refs).wetStock.afterDipId,
      nothing_sold: true,
      sold_during_milli: '0',
      received_milli: '9900000',
    }),
  },
  delivery_meter_readings: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: wet(refs).stationId,
      delivery_id: wet(refs).wetStock.deliveryId,
      tank_id: wet(refs).tankId,
      nozzle_id: wet(refs).nozzleId,
      before_meter: '100.00',
      after_meter: '120.00',
    }),
  },
  delivery_costs: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: wet(refs).stationId,
      delivery_id: wet(refs).wetStock.deliveryId,
      product_cost_per_unit_kobo: '80000',
      freight_kobo: '0',
      other_costs_kobo: '0',
      entered_by: wet(refs).userId,
      entered_at: '2026-12-19T10:00:00Z',
    }),
  },
  delivery_claims: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: wet(refs).stationId,
      delivery_id: wet(refs).wetStock.spareDeliveryId,
      short_milli: '100000',
      note: 'Battery claim',
      opened_at: '2026-12-19T09:45:00Z',
      created_by: wet(refs).userId,
    }),
  },
  delivery_claim_events: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      claim_id: wet(refs).wetStock.claimId,
      status: 'written_off',
      note: 'Battery',
      decided_by: wet(refs).userId,
    }),
  },
  tank_transfers: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => transferRow(tenantId, wet(refs), randomUUID()),
  },
  tank_transfer_arrivals: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: wet(refs).stationId,
      transfer_id: wet(refs).wetStock.transferId,
      before_dip_id: wet(refs).wetStock.beforeDipId,
      after_dip_id: wet(refs).wetStock.afterDipId,
      received_milli: '500000',
      arrived_at: '2026-12-19T12:30:00Z',
      trading_day: DAY,
      created_by: wet(refs).userId,
    }),
  },
  tank_ledger: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      station_id: wet(refs).stationId,
      tank_id: wet(refs).tankId,
      product_id: wet(refs).fuelProductId,
      entry_type: 'delivery',
      quantity_milli: '9900000',
      trading_day: DAY,
      occurred_at: '2026-12-19T09:40:00Z',
      source_type: 'delivery',
      source_id: randomUUID(),
    }),
  },
  wetstock_tolerances: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      product_id: wet(refs).fuelProductId,
      tolerance_bp: 50,
      set_by: wet(refs).userId,
    }),
  },
};

/** Creates the rows the wet-stock fixtures point at. Run as the superuser, after createForecourt. */
export async function createWetStockRefs(
  admin: AdminClient,
  tenantId: string,
  refs: TenantRefs,
): Promise<WetStockRefs> {
  const ids: WetStockRefs = {
    secondTankId: randomUUID(),
    beforeDipId: randomUUID(),
    afterDipId: randomUUID(),
    deliveryId: randomUUID(),
    spareDeliveryId: randomUUID(),
    claimId: randomUUID(),
    transferId: randomUUID(),
  };
  const insert = (table: string, row: Record<string, unknown>) =>
    admin.query(
      `INSERT INTO ${table} (${Object.keys(row).join(', ')})
       VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`)})`,
      Object.values(row),
    );
  await admin.query(
    `INSERT INTO tanks (id, tenant_id, station_id, product_id, name, capacity_milli)
     VALUES ($1, $2, $3, $4, $5, 33000000)`,
    [
      ids.secondTankId,
      tenantId,
      refs.stationId,
      refs.fuelProductId,
      `Ref tank ${ids.secondTankId}`,
    ],
  );
  await insert('dips', dipRow(tenantId, refs, ids.beforeDipId, refs.tankId, 100));
  await insert('dips', dipRow(tenantId, refs, ids.afterDipId, refs.tankId, 1090));
  await insert('deliveries', deliveryRow(tenantId, refs, ids.deliveryId));
  await insert('deliveries', deliveryRow(tenantId, refs, ids.spareDeliveryId));
  await insert('delivery_tanks', {
    id: randomUUID(),
    tenant_id: tenantId,
    station_id: refs.stationId,
    delivery_id: ids.deliveryId,
    tank_id: refs.tankId,
    before_dip_id: ids.beforeDipId,
    after_dip_id: ids.afterDipId,
    nothing_sold: false,
    sold_during_milli: '0',
    received_milli: '9900000',
  });
  await insert('delivery_claims', {
    id: ids.claimId,
    tenant_id: tenantId,
    station_id: refs.stationId,
    delivery_id: ids.deliveryId,
    short_milli: '100000',
    note: 'Ref claim',
    opened_at: '2026-12-19T09:45:00Z',
    created_by: refs.userId,
  });
  await insert('tank_transfers', transferRow(tenantId, { ...refs, wetStock: ids }, ids.transferId));
  return ids;
}
