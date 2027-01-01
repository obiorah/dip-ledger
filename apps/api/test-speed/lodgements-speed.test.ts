// RPT-09 (ADR 0025): times the Bank page and its report after a year of days: 2 stations, 3 shifts and 2 tills a day,
// a lodgement a day. `pnpm --filter api test:speed` prints the table; it only measures.
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import type { LodgementsPage } from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { addDays, tradingDayOf } from '@dip-ledger/domain';
import { bootApp, createWorld, signIn, type ApiClient, type World } from '../test/support/world.js';

let app: INestApplication;
let world: World;
let owner: ApiClient;
const DAYS = 365;
const RUNS = 20;
const today = tradingDayOf(new Date(), '06:00');
const yesterday = addDays(today, -1);

beforeAll(async () => {
  const booted = await bootApp();
  app = booted.app;
  const adminUrl = inject('testDatabase').adminUrl;
  world = await createWorld(adminUrl);
  owner = await signIn(booted.baseUrl, world.owner.email, world.tenantId);
  await withClient(adminUrl, async (admin) => {
    const values = [world.tenantId, world.attendant.userId, today];
    const perDay = (each: string) => `
      FROM (SELECT id AS station_id FROM stations WHERE tenant_id = $1) st
      CROSS JOIN generate_series(1, ${DAYS}) d CROSS JOIN ${each}
      CROSS JOIN LATERAL (SELECT ($3::date - d) AS day, ($3::date - d) + time '08:00' + n * interval '6 hours' AS at) w`;
    await admin.query(
      `WITH s AS (INSERT INTO shifts (id, tenant_id, station_id, attendant_id, mode, status, opened_at, trading_day, created_by)
           SELECT gen_random_uuid(), $1, st.station_id, $2, 'totals', 'closed', w.at, w.day, $2
             ${perDay('generate_series(0, 2) n')} RETURNING *),
         c AS (INSERT INTO shift_closings (id, tenant_id, station_id, shift_id, version, closed_at, expected_sales_kobo, created_by)
           SELECT gen_random_uuid(), $1, station_id, id, 1, opened_at + interval '5 hours', 90000000, $2 FROM s RETURNING *)
       INSERT INTO shift_declarations (id, tenant_id, station_id, shift_id, closing_id, attempt, card_kobo, transfer_kobo,
           expected_sales_kobo, expected_cash_kobo, declared_cash_kobo, variance_kobo, band, declared_at, created_by)
         SELECT gen_random_uuid(), $1, station_id, shift_id, id, 1, 20000000, 10000000, 90000000, 60000000, 60000000, 0,
                'automatic', closed_at, $2 FROM c`,
      values,
    );
    await admin.query(
      `WITH t AS (INSERT INTO till_sessions (id, tenant_id, station_id, cashier_id, opening_float_kobo, status, opened_at,
             trading_day, created_by, device_id)
           SELECT gen_random_uuid(), $1, st.station_id, $2, 1000000, 'closed', w.at, w.day, $2, gen_random_uuid()
             ${perDay('generate_series(0, 1) n')} RETURNING *)
       INSERT INTO till_closings (id, tenant_id, station_id, till_session_id, attempt, cash_sales_kobo, cash_refunds_kobo,
           petty_cash_kobo, opening_float_kobo, card_kobo, transfer_kobo, expected_cash_kobo, declared_cash_kobo,
           variance_kobo, band, closed_at, created_by, device_id)
         SELECT gen_random_uuid(), $1, station_id, id, 1, 20000000, 0, 0, 1000000, 0, 0, 21000000, 21000000, 0,
                'automatic', opened_at + interval '5 hours', $2, device_id FROM t`,
      values,
    );
    await admin.query(
      `WITH a AS (INSERT INTO bank_accounts (id, tenant_id, bank_name, name, created_by)
           VALUES (gen_random_uuid(), $1, 'Zenith', 'Main', $2) RETURNING id),
         l AS (INSERT INTO lodgements (id, tenant_id, station_id, bank_account_id, amount_kobo, reference, lodged_on,
             trading_day, created_by)
           SELECT gen_random_uuid(), $1, st.station_id, a.id, 219990000, 'T' || d, w.day, w.day, $2
             ${perDay('(VALUES (0)) one(n)')} CROSS JOIN a RETURNING *)
       INSERT INTO lodgement_days (tenant_id, station_id, lodgement_id, covered_day, amount_kobo)
         SELECT $1, station_id, id, trading_day, amount_kobo FROM l`,
      values,
    );
    await admin.query('ANALYZE');
  });
});
afterAll(() => app?.close());

it('RPT-09 times the running total after a year of days', async () => {
  const lines: string[] = [];
  const timed = async (what: string, path: string) => {
    const took: number[] = [];
    let body = '';
    for (let run = 0; run < RUNS; run++) {
      const from = performance.now();
      const response = await owner.get(path);
      body = await response.text();
      took.push(performance.now() - from);
      expect(response.status, body).toBe(200);
    }
    took.sort((a, b) => a - b);
    lines.push(
      `| ${what} | ${Math.round(took[RUNS / 2]!)} ms | ${Math.round(took.at(-2)!)} ms | under 500 ms |`,
    );
    return body;
  };
  const last14 = `from=${addDays(yesterday, -13)}&to=${yesterday}`;
  const page = JSON.parse(
    await timed('Bank page, 14 days', `/bank/lodgements?${last14}`),
  ) as LodgementsPage;
  // Each day is ₦100 short: 3 × ₦600,000 and 2 × ₦200,000 to lodge, ₦2,199,900 lodged.
  for (const start of page.starts)
    expect(start.broughtForwardKobo).toBe((-10_000n * BigInt(DAYS - 14)).toString());
  await timed(
    'Bank page, first 14 days of the year',
    `/bank/lodgements?from=${addDays(today, -DAYS)}&to=${addDays(today, -DAYS + 13)}`,
  );
  await timed(
    'Report, 92 days',
    `/reports/cash-lodged?from=${addDays(yesterday, -91)}&to=${yesterday}`,
  );
  process.stdout.write(
    ['| What | Middle | 95th | Target |', '| --- | --- | --- | --- |', ...lines].join('\n') + '\n',
  );
});
