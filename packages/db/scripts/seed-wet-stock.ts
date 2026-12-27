// pnpm db:seed --walk, after the walk's shifts (seed-walk.ts): the wet stock P1.4's walk needs at Sunrise
// Ikeja (WET-01 to WET-13). Like the rest of --walk it runs only against a local database and a local API, and
// records go up the way the phone sends them: Tunde Bakare, the station manager, signs in on the Ikeja tablet.
//
//   Tank 3 (PMS)   a second tank with a curved calibration chart (a horizontal cylinder), and no nozzles
//   Dips           the opening and closing dips of ten trading days that end a week before today, and today's
//                  opening dips; each closing is the expected stock give or take a few litres, so days fall
//                  within and beyond the tolerance as the dip stick's millimetres allow
//   Deliveries     AGO into Tank 2, short above the tolerance with a claim note and no cost yet ("cost
//                  missing"); PMS into Tank 3, with its costs
//   Transfer       PMS from Tank 1 to Tank 3, sent and arrived
//
// Running it again adds nothing once Ikeja has a dip. It never changes or removes a record.
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { dipVolume, tradingDayBounds, tradingDayOf, type CalibrationRow } from '@dip-ledger/domain';
import { requireEnv } from '../src/env.js';
import type { TenantDatabase } from '../src/tenant.js';
import type { Person } from './seed-demo.js';
import { DEMO_SINCE } from './seed-people.js';
import { local, recordId, upload, type Entry } from './seed-today.js';

const id = (n: number) => `5eed0000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const TENANT = id(100);
const IKEJA = id(101);
const TANK_3 = id(120);
const MINUTE = 60_000;
const DAYS = 10;
/** A whole litre, in thousandths. */
const LITRE = 1000n;

const tunde: Person = {
  id: id(2),
  name: 'Tunde Bakare',
  email: null,
  staffNumber: '0002',
  pin: '2468',
  roles: [{ role: 'station_manager', station: 'ikeja' }],
  since: DEMO_SINCE,
};

const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

interface Tank {
  id: string;
  name: string;
  chart: CalibrationRow[];
}

/** The volume at a dip, from the tank's chart (BR-WET-01), as the server works it out. */
function volumeAt(tank: Tank, mm: number): bigint {
  const volume = dipVolume(tank.chart, mm);
  if (!volume.ok) throw new Error(`${tank.name}: ${mm} mm is not on its chart.`);
  return volume.volumeMilli;
}

/** The whole millimetres whose volume is nearest to `milli`. */
function dipFor(tank: Tank, milli: bigint): number {
  const top = Math.max(...tank.chart.map((row) => row.dipMm));
  let best = 0;
  let gap: bigint | null = null;
  for (let mm = 0; mm <= top; mm++) {
    const off = volumeAt(tank, mm) - milli;
    const size = off < 0n ? -off : off;
    if (gap === null || size < gap) [best, gap] = [mm, size];
  }
  return best;
}

export async function seedWetStock(db: TenantDatabase): Promise<void> {
  const apiUrl = requireEnv('API_URL');
  local(requireEnv('DATABASE_URL'), 'DATABASE_URL');
  local(apiUrl, 'API_URL');
  const now = new Date();

  const plan = await db.withTenant({ tenantId: TENANT, userId: null }, async (tx) => {
    const [tenant] = (
      await tx.execute<{ start: string }>(sql`
        SELECT trading_day_start::text AS start FROM tenants WHERE id = ${TENANT}`)
    ).rows;
    if (!tenant) throw new Error('Sunrise Fuels is not seeded. Run pnpm db:seed first.');
    // The second chart: a horizontal cylinder's S-curve, 3x² − 2x³ of the capacity at x = dip ÷ 2,500 mm.
    await tx.execute(sql`
      WITH tank AS (
        INSERT INTO tanks (id, tenant_id, station_id, product_id, name, capacity_milli, low_level_percent, dead_stock_milli)
        SELECT ${TANK_3}, ${TENANT}, ${IKEJA}, id, 'Tank 3 (PMS)', 30000000, 10, 500000
          FROM products WHERE preset_key = 'PMS'
        ON CONFLICT (id) DO NOTHING RETURNING id)
      INSERT INTO tank_calibration_rows (tenant_id, station_id, tank_id, dip_mm, volume_milli)
      SELECT ${TENANT}, ${IKEJA}, tank.id, step * 100,
             30000000::bigint * (75 * step * step - 2 * step * step * step) / 15625
        FROM tank, generate_series(0, 25) AS step`);
    const [dipped] = (
      await tx.execute<{ count: string }>(sql`
        SELECT count(*)::text AS count FROM dips WHERE station_id = ${IKEJA}`)
    ).rows;
    const tanks = (
      await tx.execute<{ id: string; name: string; product_id: string; preset: string | null }>(sql`
        SELECT t.id, t.name, t.product_id, p.preset_key AS preset FROM tanks t
          JOIN products p ON p.id = t.product_id
         WHERE t.station_id = ${IKEJA} AND t.archived_at IS NULL ORDER BY t.name`)
    ).rows;
    const charts = (
      await tx.execute<{ tank_id: string; dip_mm: number; volume_milli: string }>(sql`
        SELECT tank_id, dip_mm, volume_milli::text FROM tank_calibration_rows WHERE station_id = ${IKEJA}`)
    ).rows;
    // BR-WET-02: the meter sales the walk's closed shifts posted, by tank and day.
    const sales = (
      await tx.execute<{ tank_id: string; day: string; milli: string }>(sql`
        SELECT tank_id, trading_day::text AS day, (-sum(quantity_milli))::text AS milli FROM tank_ledger
         WHERE station_id = ${IKEJA} AND entry_type IN ('sale', 'reversal') GROUP BY 1, 2`)
    ).rows;
    return {
      start: tenant.start,
      today: tradingDayOf(now, tenant.start),
      dipped: Number(dipped!.count) > 0,
      tanks: tanks.map((tank) => ({
        id: tank.id,
        name: tank.name,
        productId: tank.product_id,
        preset: tank.preset,
        chart: charts
          .filter((row) => row.tank_id === tank.id)
          .map((row) => ({ dipMm: row.dip_mm, volumeMilli: BigInt(row.volume_milli) })),
      })),
      sold: new Map(sales.map((row) => [`${row.tank_id} ${row.day}`, BigInt(row.milli)])),
    };
  });
  if (plan.dipped) {
    console.log('Wet stock at Sunrise Ikeja: dips are there already, nothing added.');
    return;
  }

  const byName = (name: string) => {
    const tank = plan.tanks.find((t) => t.name === name);
    if (!tank) throw new Error(`Sunrise Ikeja has no ${name}.`);
    return tank;
  };
  const pms = byName('Tank 1 (PMS)');
  const ago = byName('Tank 2 (AGO)');
  const curved = byName('Tank 3 (PMS)');
  const ours = [pms, ago, curved];
  for (const tank of plan.tanks)
    if (!ours.includes(tank))
      throw new Error(`Sunrise Ikeja has a tank the walk does not know: ${tank.name}.`);

  const entries: Entry[] = [];
  const dip = (tank: Tank, purpose: string, mm: number, at: Date): string => {
    const dipId = recordId(at);
    entries.push({
      table: 'dips',
      at,
      id: dipId,
      data: { tank_id: tank.id, purpose, dip_mm: mm.toString() },
    });
    return dipId;
  };
  /** Each tank's stock by its dips: the last dip's millimetres. */
  const level = new Map<string, number>([
    [pms.id, 1400],
    [ago.id, 900],
    [curved.id, 600],
  ]);
  /** Litres off the expected closing, a few a day: the dip stick and the tank, not a formula. */
  const drift = [0n, -9n, 5n, -20n, 0n, -40n, 12n, -4n, -15n, 3n];

  const last = addDays(plan.today, -8);
  const first = addDays(last, -(DAYS - 1));
  const days = Array.from({ length: DAYS }, (_, i) => addDays(first, i));
  for (const [i, day] of days.entries()) {
    const { from } = tradingDayBounds(day, plan.start);
    const at = (minutes: number) => new Date(from.getTime() + minutes * MINUTE);
    // WET-02: the first day's opening dips; after it the day before's closing dip is the opening.
    if (i === 0) for (const tank of ours) dip(tank, 'opening', level.get(tank.id)!, at(20));
    const expected = new Map(ours.map((tank) => [tank.id, volumeAt(tank, level.get(tank.id)!)]));

    if (i === 2) {
      // WET-03, WET-04, WET-11: 6,600 L on the waybill, 66 L short, above the 0.3% tolerance; no cost yet.
      // Between 09:00 and 10:00 nothing is sold from Tank 2: the walk's shifts sell PMS only.
      const before = level.get(ago.id)!;
      const after = before + 495;
      const beforeId = dip(ago, 'delivery_before', before, at(180));
      const afterId = dip(ago, 'delivery_after', after, at(240));
      entries.push({
        table: 'deliveries',
        at: at(245),
        data: {
          product_id: ago.productId,
          depot: 'Apapa depot',
          supplier: 'Coastal Petroleum',
          waybill_no: 'WB-20417',
          truck_no: 'LND 482 XA',
          driver_name: 'Sule Garba',
          seal_numbers: '88120, 88121',
          waybill_milli: (6_600n * LITRE).toString(),
          discharge_started_at: at(185).toISOString(),
          discharge_ended_at: at(235).toISOString(),
          claim_note: 'Short on the dips after the discharge; the driver signed the shortage.',
          tanks: JSON.stringify([
            {
              tank_id: ago.id,
              before_dip_id: beforeId,
              after_dip_id: afterId,
              nothing_sold: true,
              meters: [],
            },
          ]),
        },
      });
      expected.set(ago.id, expected.get(ago.id)! + volumeAt(ago, after) - volumeAt(ago, before));
      level.set(ago.id, after);
    }
    if (i === 4) {
      // WET-13: about 2,000 L from Tank 1 to Tank 3 at 16:00, after the day's shift (nothing sold meanwhile).
      const before = level.get(pms.id)!;
      const after = before - 111;
      const beforeId = dip(pms, 'transfer_before', before, at(600));
      const afterId = dip(pms, 'transfer_after', after, at(630));
      const transferId = recordId(at(632));
      entries.push({
        table: 'tank_transfers',
        at: at(632),
        id: transferId,
        data: {
          from_tank_id: pms.id,
          to_station_id: IKEJA,
          to_tank_id: curved.id,
          before_dip_id: beforeId,
          after_dip_id: afterId,
          sent_at: at(632).toISOString(),
        },
      });
      const sent = volumeAt(pms, before) - volumeAt(pms, after);
      const into = level.get(curved.id)!;
      const intoAfter = dipFor(curved, volumeAt(curved, into) + sent);
      const arrivalBefore = dip(curved, 'transfer_before', into, at(640));
      const arrivalAfter = dip(curved, 'transfer_after', intoAfter, at(670));
      entries.push({
        table: 'tank_transfer_arrivals',
        at: at(672),
        data: {
          transfer_id: transferId,
          before_dip_id: arrivalBefore,
          after_dip_id: arrivalAfter,
          arrived_at: at(672).toISOString(),
        },
      });
      expected.set(pms.id, expected.get(pms.id)! - sent);
      expected.set(
        curved.id,
        expected.get(curved.id)! + volumeAt(curved, intoAfter) - volumeAt(curved, into),
      );
      level.set(pms.id, after);
      level.set(curved.id, intoAfter);
    }
    if (i === 6) {
      // WET-03, WET-06: 10,000 L into Tank 3, on the curved chart, with its costs.
      const before = level.get(curved.id)!;
      const after = dipFor(curved, volumeAt(curved, before) + 10_000n * LITRE);
      const beforeId = dip(curved, 'delivery_before', before, at(120));
      const afterId = dip(curved, 'delivery_after', after, at(200));
      entries.push({
        table: 'deliveries',
        at: at(205),
        data: {
          product_id: curved.productId,
          depot: 'Lekki depot',
          supplier: 'Coastal Petroleum',
          waybill_no: 'WB-20533',
          truck_no: 'KJA 117 BC',
          driver_name: 'Ifeanyi Okoro',
          waybill_milli: (10_000n * LITRE).toString(),
          discharge_started_at: at(125).toISOString(),
          discharge_ended_at: at(195).toISOString(),
          product_cost_per_unit_kobo: '88000',
          freight_kobo: '15000000',
          other_costs_kobo: '2000000',
          tanks: JSON.stringify([
            {
              tank_id: curved.id,
              before_dip_id: beforeId,
              after_dip_id: afterId,
              nothing_sold: true,
              meters: [],
            },
          ]),
        },
      });
      expected.set(
        curved.id,
        expected.get(curved.id)! + volumeAt(curved, after) - volumeAt(curved, before),
      );
      level.set(curved.id, after);
    }

    for (const tank of ours) {
      const sold = plan.sold.get(`${tank.id} ${day}`) ?? 0n;
      // Tank 1 drifts; the others are dipped as expected, except one night's loss from Tank 2.
      const off = tank === pms ? drift[i]! : tank === ago && i === 7 ? -13n : 0n;
      const mm = dipFor(tank, expected.get(tank.id)! - sold + off * LITRE);
      dip(tank, 'closing', mm, at(23 * 60));
      level.set(tank.id, mm);
    }
  }
  // WET-02: today's opening dips, so today waits for its closing dips ("Dip missing" until then).
  const { from: todayFrom } = tradingDayBounds(plan.today, plan.start);
  const opened = new Date(todayFrom.getTime() + 20 * MINUTE);
  if (opened < now) for (const tank of ours) dip(tank, 'opening', level.get(tank.id)!, opened);

  const version = (
    JSON.parse(
      readFileSync(new URL('../../../apps/station/app.json', import.meta.url), 'utf8'),
    ) as { expo: { version: string } }
  ).expo.version;
  await upload(apiUrl, version, tunde, entries);

  console.log(`Wet stock at Sunrise Ikeja, added through the phone's upload path:`);
  console.log(
    `  Tank 3 (PMS) with a curved chart; dips from ${first} to ${last}, and today's openings`,
  );
  console.log(`  ${days[2]}: AGO delivery 66 L short, claim open, cost missing`);
  console.log(`  ${days[4]}: transfer from Tank 1 to Tank 3`);
  console.log(`  ${days[6]}: PMS delivery into Tank 3 with its costs`);
}
