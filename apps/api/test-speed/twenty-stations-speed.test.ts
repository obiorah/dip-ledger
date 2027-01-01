// RPT-02, RPT-12 (PRD "Performance"): a business of 20 stations after a year. Home and its trend are ready in 3 s, and a
// report of 10,000 rows is a file in 15 s. `pnpm --filter api test:speed` prints the table and fails above the targets.
// Each station: 3 shifts and 2 tills a day, with 600 shop and 300 fuel sales a day in the last 15 days, which are what
// Home reads, and 20 and 30 a day before them.
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import type { Overview, OverviewTrend, ReportDocument } from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { addDays, EXPORT_ROW_LIMIT, tradingDayOf } from '@dip-ledger/domain';
import { bootApp, createWorld, signIn, type ApiClient, type World } from '../test/support/world.js';

let app: INestApplication;
let world: World;
let owner: ApiClient;
const STATIONS = 20;
const DAYS = 365;
/** Sold at every station, so the sales by item are one row for each: the most a file is made of at once. */
const ITEMS = EXPORT_ROW_LIMIT / STATIONS;
const RUNS = 10;
const today = tradingDayOf(new Date(), '06:00');
const yesterday = addDays(today, -1);

beforeAll(async () => {
  const booted = await bootApp();
  app = booted.app;
  const adminUrl = inject('testDatabase').adminUrl;
  world = await createWorld(adminUrl);
  owner = await signIn(booted.baseUrl, world.owner.email, world.tenantId);
  await withClient(adminUrl, async (admin) => {
    const seed = (text: string, ...more: unknown[]) => admin.query(text, [world.tenantId, ...more]);
    const person = world.attendant.userId;
    await seed(
      `INSERT INTO stations (tenant_id, name)
       SELECT $1, 'Station ' || lpad(n::text, 2, '0') FROM generate_series(3, ${STATIONS}) n`,
    );
    // The rows below fit together as they are made; checking each reference would take most of the time.
    await admin.query('SET session_replication_role = replica');
    await seed(
      `INSERT INTO products (tenant_id, kind, name, unit, vat_status)
       SELECT $1, 'mart', 'Speed item ' || lpad(n::text, 4, '0'), 'piece', 'zero_rated' FROM generate_series(1, ${ITEMS}) n`,
    );
    await seed(
      `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
       SELECT $1, id, 95000, now() - interval '400 days', $2 FROM products WHERE tenant_id = $1`,
      person,
    );
    await seed(
      `WITH t AS (INSERT INTO tanks (tenant_id, station_id, product_id, name, capacity_milli)
           SELECT $1, s.id, p.id, 'Tank ' || p.preset_key, 90000000 FROM stations s, products p
            WHERE s.tenant_id = $1 AND p.tenant_id = $1 AND p.preset_key IN ('PMS', 'AGO') RETURNING *),
         u AS (INSERT INTO pumps (tenant_id, station_id, name)
           SELECT $1, id, 'Pump 1' FROM stations WHERE tenant_id = $1 RETURNING *)
       INSERT INTO nozzles (tenant_id, station_id, pump_id, tank_id, name, starting_meter, meter_reading)
         SELECT $1, t.station_id, u.id, t.id, t.name, 0, 0 FROM t JOIN u ON u.station_id = t.station_id`,
    );
    await seed(
      `INSERT INTO shifts (id, tenant_id, station_id, attendant_id, mode, status, opened_at, trading_day, created_by)
       SELECT gen_random_uuid(), $1, s.id, $2, 'per_transaction', 'closed',
              ($3::date - d) + time '06:00' + n * interval '5 hours', $3::date - d, $2
         FROM stations s, generate_series(1, ${DAYS}) d, generate_series(0, 2) n WHERE s.tenant_id = $1`,
      person,
      today,
    );
    await seed(
      `INSERT INTO shift_nozzles (tenant_id, station_id, shift_id, nozzle_id, tank_id, product_id, opening_meter,
           previous_meter, released_at)
       SELECT $1, s.station_id, s.id, n.id, t.id, t.product_id, 0, 0, s.opened_at + interval '5 hours'
         FROM shifts s JOIN nozzles n ON n.station_id = s.station_id JOIN tanks t ON t.id = n.tank_id
        WHERE s.tenant_id = $1`,
    );
    // 10 litres at ₦950, turn about from either nozzle and by each method.
    await seed(
      `INSERT INTO fuel_sales (id, tenant_id, station_id, shift_id, nozzle_id, product_id, entered_as, quantity_milli,
           unit_price_kobo, amount_kobo, price_in_force_kobo, method, sold_at, trading_day, created_by)
       SELECT gen_random_uuid(), $1, s.station_id, s.id, z.nozzle_id, z.product_id, 'litres', 10000, 95000, 950000, 95000,
              (ARRAY['cash', 'card', 'transfer'])[1 + n % 3], s.opened_at + n * interval '1 minute', s.trading_day, $2
         FROM shifts s
         JOIN shift_nozzles z ON z.shift_id = s.id
         CROSS JOIN LATERAL generate_series(1, CASE WHEN s.trading_day >= $3::date - 15 THEN 50 ELSE 5 END) n
        WHERE s.tenant_id = $1`,
      person,
      today,
    );
    await seed(
      `WITH sold AS (SELECT shift_id, nozzle_id, sum(quantity_milli)::bigint AS milli, sum(amount_kobo)::bigint AS kobo
             FROM fuel_sales WHERE tenant_id = $1 GROUP BY 1, 2),
         c AS (INSERT INTO shift_closings (id, tenant_id, station_id, shift_id, version, closed_at, expected_sales_kobo, created_by)
           SELECT gen_random_uuid(), $1, s.station_id, s.id, 1, s.opened_at + interval '5 hours',
                  (SELECT sum(kobo) FROM sold WHERE shift_id = s.id), $2
             FROM shifts s WHERE s.tenant_id = $1 RETURNING *),
         g AS (INSERT INTO shift_closing_segments (tenant_id, station_id, shift_id, closing_id, nozzle_id, segment, starts_at,
             price_kobo, opening_meter, end_meter, returned_milli, sold_milli, value_kobo)
           SELECT $1, c.station_id, c.shift_id, c.id, sold.nozzle_id, 0, c.closed_at - interval '5 hours', 95000, 0,
                  sold.milli / 1000, 0, sold.milli, sold.kobo
             FROM c JOIN sold ON sold.shift_id = c.shift_id RETURNING *),
         l AS (INSERT INTO tank_ledger (tenant_id, station_id, tank_id, product_id, entry_type, quantity_milli, trading_day,
             occurred_at, source_type, source_id, closing_version)
           SELECT $1, c.station_id, t.id, t.product_id, 'sale', -g.sold_milli, s.trading_day, c.closed_at, 'shift_closing',
                  c.id, 1
             FROM g JOIN c ON c.id = g.closing_id JOIN shifts s ON s.id = c.shift_id
             JOIN nozzles n ON n.id = g.nozzle_id JOIN tanks t ON t.id = n.tank_id)
       INSERT INTO shift_declarations (id, tenant_id, station_id, shift_id, closing_id, attempt, card_kobo, transfer_kobo,
           expected_sales_kobo, expected_cash_kobo, declared_cash_kobo, variance_kobo, band, declared_at, created_by)
         SELECT gen_random_uuid(), $1, c.station_id, c.shift_id, c.id, 1, 0, 0, c.expected_sales_kobo, c.expected_sales_kobo,
                c.expected_sales_kobo - 10000, -10000, 'automatic', c.closed_at, $2 FROM c`,
      person,
    );
    await seed(
      `INSERT INTO terminal_totals (id, tenant_id, station_id, trading_day, shift_id, label, total_kobo, entered_at, created_by)
       SELECT gen_random_uuid(), $1, station_id, trading_day, id, 'T1', 3000000, opened_at + interval '5 hours', $2
         FROM shifts WHERE tenant_id = $1`,
      person,
    );
    await seed(
      `INSERT INTO dips (id, tenant_id, station_id, tank_id, purpose, dip_mm, volume_milli, dipped_at, trading_day, created_by)
       SELECT gen_random_uuid(), $1, t.station_id, t.id, p.purpose, 1000, 40000000,
              ($3::date - d) + p.at, $3::date - d, $2
         FROM tanks t, generate_series(1, ${DAYS}) d,
              (VALUES ('opening', time '06:00'), ('closing', time '21:30')) p(purpose, at)
        WHERE t.tenant_id = $1`,
      person,
      today,
    );
    await seed(
      `INSERT INTO till_sessions (id, tenant_id, station_id, cashier_id, opening_float_kobo, status, opened_at, trading_day,
           created_by, device_id)
       SELECT gen_random_uuid(), $1, s.id, $2, 1000000, 'closed', ($3::date - d) + time '07:00' + n * interval '6 hours',
              $3::date - d, $2, $4
         FROM stations s, generate_series(1, ${DAYS}) d, generate_series(0, 1) n WHERE s.tenant_id = $1`,
      person,
      today,
      world.device.id,
    );
    await seed(
      `WITH items AS (SELECT id, row_number() OVER (ORDER BY name) - 1 AS n FROM products
              WHERE tenant_id = $1 AND kind = 'mart'),
         made AS MATERIALIZED (SELECT gen_random_uuid() AS id, t.id AS till_id, t.station_id, t.opened_at, t.trading_day,
                row_number() OVER (PARTITION BY t.station_id ORDER BY t.opened_at DESC, n) AS seq,
                row_number() OVER () AS receipt
           FROM till_sessions t
           CROSS JOIN LATERAL generate_series(1, CASE WHEN t.trading_day >= $3::date - 15 THEN 300 ELSE 10 END) n
          WHERE t.tenant_id = $1),
         s AS (INSERT INTO mart_sales (id, tenant_id, station_id, till_session_id, receipt_no, receipt_seq, gross_kobo,
             discount_kobo, total_kobo, vat_kobo, sold_at, trading_day, created_by, device_id)
           SELECT id, $1, station_id, till_id, 'S-1-' || receipt, receipt, 120000, 0, 120000, 0, opened_at, trading_day, $2, $4
             FROM made),
         l AS (INSERT INTO mart_sale_lines (id, tenant_id, station_id, till_session_id, sale_id, line_no, product_id, unit_name,
             factor_milli, quantity_milli, base_quantity_milli, unit_price_kobo, price_source, gross_kobo, line_discount_kobo,
             sale_discount_kobo, net_kobo, vat_status, vat_rate_bp, vat_kobo)
           SELECT gen_random_uuid(), $1, made.station_id, till_id, made.id, 1, items.id, 'piece', 1000, 1000, 1000, 120000,
                  'retail', 120000, 0, 0, 120000, 'zero_rated', 0, 0
             FROM made JOIN items ON items.n = made.seq % ${ITEMS})
       INSERT INTO mart_sale_payments (id, tenant_id, station_id, till_session_id, sale_id, method, amount_kobo)
         SELECT gen_random_uuid(), $1, station_id, till_id, id, (ARRAY['cash', 'card', 'transfer'])[1 + seq % 3], 120000
           FROM made`,
      person,
      today,
      world.device.id,
    );
    await seed(
      `INSERT INTO till_closings (id, tenant_id, station_id, till_session_id, attempt, cash_sales_kobo, cash_refunds_kobo,
           petty_cash_kobo, opening_float_kobo, card_kobo, transfer_kobo, expected_cash_kobo, declared_cash_kobo,
           variance_kobo, band, closed_at, created_by, device_id)
       SELECT gen_random_uuid(), $1, station_id, id, 1, 12000000, 0, 0, 1000000, 12000000, 12000000, 13000000, 13000000, 0,
              'automatic', opened_at + interval '6 hours', $2, device_id FROM till_sessions WHERE tenant_id = $1`,
      person,
    );
    await seed(
      `INSERT INTO expenses (id, tenant_id, station_id, category_id, amount_kobo, payee, source, spent_on, made_at,
           trading_day, limit_kobo, created_by)
       SELECT gen_random_uuid(), $1, s.id, (SELECT id FROM expense_categories WHERE tenant_id = $1 ORDER BY id LIMIT 1),
              500000, 'Driver', 'bank_transfer', $3::date - d, ($3::date - d) + time '12:00', $3::date - d, 1000000, $2
         FROM stations s, generate_series(1, ${DAYS}) d, generate_series(1, 2) n WHERE s.tenant_id = $1`,
      person,
      today,
    );
    await admin.query('ANALYZE');
  });
}, 300_000);
afterAll(() => app?.close());

const lines: string[] = [];
async function timed(what: string, runs: number, targetMs: number, work: () => Promise<unknown>) {
  const took: number[] = [];
  for (let run = 0; run < runs; run += 1) {
    const from = performance.now();
    await work();
    took.push(performance.now() - from);
  }
  took.sort((a, b) => a - b);
  const slowest = took.at(-1)!;
  lines.push(
    `| ${what} | ${Math.round(took[runs >> 1]!)} ms | ${Math.round(slowest)} ms | under ${targetMs / 1000} s |`,
  );
  expect(slowest, what).toBeLessThan(targetMs);
}
const json = async <T>(path: string) => {
  const response = await owner.get(path);
  expect(response.status).toBe(200);
  return (await response.json()) as T;
};
afterAll(() => {
  process.stdout.write(
    ['| What | Middle | Slowest | Target |', '| --- | --- | --- | --- |', ...lines].join('\n') +
      '\n',
  );
});

it('RPT-02 Home and its trend of 20 stations after a year are ready in under 3 seconds', async () => {
  const at = `tradingDay=${yesterday}`;
  const overview = await json<Overview>(`/overview?${at}`);
  // A day of each station: 300 fuel sales of ₦9,500 and 600 shop sales of ₦1,200.
  expect(overview.stations).toHaveLength(STATIONS);
  expect(overview.totals.salesKobo).toBe(String(STATIONS * 300 * 950_000));
  expect(overview.figures.shopKobo).toBe(String(STATIONS * 600 * 120_000));
  const trend = await json<OverviewTrend>(`/overview/trend?${at}`);
  expect(trend.days.map(({ total }) => total.valueKobo)).toEqual(
    Array.from({ length: 14 }, () => String(STATIONS * 300 * 950_000)),
  );
  await timed('Home', RUNS, 3000, () => json(`/overview?${at}`));
  await timed('Its trend', RUNS, 3000, () => json(`/overview/trend?${at}`));
  await timed('Both at once', RUNS, 3000, () =>
    Promise.all([json(`/overview?${at}`), json(`/overview/trend?${at}`)]),
  );
});

it('RPT-12 a report of 10,000 rows is an Excel file, and a PDF, in under 15 seconds', async () => {
  const period = `from=${addDays(yesterday, -91)}&to=${yesterday}`;
  const report = await json<ReportDocument>(`/reports/shop-sales-by-item?${period}`);
  expect(report.rows).toHaveLength(EXPORT_ROW_LIMIT);
  for (const [format, magic] of [
    ['xlsx', 'PK'],
    ['pdf', '%PDF'],
  ] as const)
    await timed(`Shop sales by item, 10,000 rows, ${format}`, 3, 15_000, async () => {
      const file = await owner.get(`/reports/shop-sales-by-item/export?${period}&format=${format}`);
      expect(file.status).toBe(200);
      expect(Buffer.from(await file.arrayBuffer()).toString('latin1', 0, 4)).toContain(magic);
    });
});
