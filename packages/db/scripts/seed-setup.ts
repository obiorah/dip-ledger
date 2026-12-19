// The stations of the demo businesses (SET-01 to SET-13): tanks with dip charts, pumps, nozzles,
// fuel prices, and for one of them a mart catalogue of the size SET-08 expects from a pilot station.
// Like seed.ts: idempotent, and it never changes something a person has already changed.
import { sql } from 'drizzle-orm';
import type { TenantTx } from '../src/tenant.js';

export interface StationSetup {
  id: string;
  code: string;
  address: string;
  state: string;
  lga: string;
}

const START = '2026-12-01T05:00:00Z';

/** Preset key, tank size in thousandths of the unit, company price in kobo. */
const TANKS = [
  { preset: 'PMS', tank: 'Tank 1 (PMS)', capacity: 45_000_000, price: 95_000 },
  { preset: 'AGO', tank: 'Tank 2 (AGO)', capacity: 33_000_000, price: 118_000 },
];
const PUMPS = [
  { pump: 'Pump 1', nozzles: ['Tank 1 (PMS)', 'Tank 1 (PMS)'] },
  { pump: 'Pump 2', nozzles: ['Tank 1 (PMS)', 'Tank 2 (AGO)'] },
];

export async function seedStationSetup(
  tx: TenantTx,
  tenantId: string,
  ownerId: string,
  stations: StationSetup[],
) {
  for (const { preset, price } of TANKS) {
    await tx.execute(sql`
      INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
      SELECT ${tenantId}, id, ${price}, ${START}, ${ownerId} FROM products WHERE preset_key = ${preset}
      ON CONFLICT DO NOTHING`);
  }
  for (const station of stations) {
    await tx.execute(sql`
      UPDATE stations SET code = ${station.code}, address = ${station.address}, state = ${station.state},
             lga = ${station.lga}
      WHERE id = ${station.id} AND address IS NULL
        AND NOT EXISTS (SELECT 1 FROM stations WHERE code = ${station.code} AND id <> ${station.id})`);
    for (const { preset, tank, capacity } of TANKS) {
      await tx.execute(sql`
        WITH tank AS (
          INSERT INTO tanks (tenant_id, station_id, product_id, name, capacity_milli, low_level_percent, dead_stock_milli)
          SELECT ${tenantId}, ${station.id}, id, ${tank}, ${capacity}, 10, 500000 FROM products WHERE preset_key = ${preset}
          ON CONFLICT DO NOTHING RETURNING id)
        INSERT INTO tank_calibration_rows (tenant_id, station_id, tank_id, dip_mm, volume_milli)
        SELECT ${tenantId}, ${station.id}, tank.id, step * 100, ${capacity}::bigint * step / 25
          FROM tank, generate_series(0, 25) AS step`);
    }
    for (const { pump, nozzles } of PUMPS) {
      const added = await tx.execute<{ id: string }>(sql`
        INSERT INTO pumps (tenant_id, station_id, name) VALUES (${tenantId}, ${station.id}, ${pump})
        ON CONFLICT DO NOTHING RETURNING id`);
      if (!added.rows[0]) continue;
      for (const [i, tank] of nozzles.entries()) {
        await tx.execute(sql`
          INSERT INTO nozzles (tenant_id, station_id, pump_id, tank_id, name, starting_meter, meter_reading)
          SELECT ${tenantId}, ${station.id}, ${added.rows[0].id}, id, ${'AB'[i]}, 1000, 1000
            FROM tanks WHERE station_id = ${station.id} AND name = ${tank}`);
      }
    }
  }
}

/** 20 kinds of item, 15 brands, 10 sizes: 3,000 items, each with a barcode and a price. */
export async function seedMart(tx: TenantTx, tenantId: string, ownerId: string) {
  await tx.execute(sql`
    INSERT INTO product_categories (tenant_id, name)
    SELECT ${tenantId}, unnest(ARRAY['Drinks', 'Snacks', 'Toiletries', 'Car care', 'Household'])
    ON CONFLICT DO NOTHING`);
  await tx.execute(sql`
    INSERT INTO products (tenant_id, kind, name, unit, category_id, brand, sku, vat_status)
    SELECT ${tenantId}, 'mart',
           (ARRAY['Soft drink', 'Table water', 'Malt drink', 'Fruit juice',
                  'Biscuits', 'Plantain chips', 'Chocolate', 'Groundnuts',
                  'Bath soap', 'Toothpaste', 'Body cream', 'Tissue',
                  'Car shampoo', 'Coolant', 'Brake fluid', 'Air freshener',
                  'Detergent', 'Candles', 'Batteries', 'Insecticide'])[kind + 1]
             || ' size ' || (n / 300 + 1),
           'piece', category.id,
           'Demo brand ' || chr(65 + (n / 20) % 15),
           'DEMO-' || lpad((n + 1)::text, 4, '0'), 'standard'
      FROM generate_series(0, 2999) AS n
      CROSS JOIN LATERAL (SELECT n % 20 AS kind) AS k
      JOIN product_categories category
        ON category.name = (ARRAY['Drinks', 'Snacks', 'Toiletries', 'Car care', 'Household'])[kind / 4 + 1]
    ON CONFLICT DO NOTHING`);
  await tx.execute(sql`
    INSERT INTO barcodes (tenant_id, product_id, code)
    SELECT ${tenantId}, id, '20000000' || right(sku, 4) FROM products WHERE sku LIKE 'DEMO-%'
    ON CONFLICT DO NOTHING`);
  await tx.execute(sql`
    INSERT INTO product_units (tenant_id, product_id, name, factor_milli)
    SELECT ${tenantId}, id, 'Carton', 12000 FROM products WHERE sku LIKE 'DEMO-%' AND name LIKE '%drink%'
    ON CONFLICT DO NOTHING`);
  await tx.execute(sql`
    INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
    SELECT ${tenantId}, id, 20000 + right(sku, 4)::int * 50, ${START}, ${ownerId}
      FROM products WHERE sku LIKE 'DEMO-%'
    ON CONFLICT DO NOTHING`);
}
