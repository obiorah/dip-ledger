// DEV-04, DEV-09: the time of a record is checked against the server's and against its shift or till. It counts either
// way, and a manager sees one line for each shift and phone.
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vitest';
import type { SyncAttentionItem, SyncUploadResult } from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { DEFAULT_TRADING_DAY_START, tradingDayOf, uuidv7 } from '@dip-ledger/domain';
import {
  bootApp,
  createWorld,
  deviceClient,
  signIn,
  type ApiClient,
  type World,
} from '../support/world.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;
let world: World;
let owner: ApiClient;
let manager: ApiClient;
let phone: ApiClient;
let nozzleId: string;

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
});
afterAll(() => app?.close());

const rows = <T extends object>(text: string, values: unknown[] = [world.tenantId]) =>
  withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);
const json = async <T>(response: Response, status = 200): Promise<T> => {
  if (response.status !== status) throw new Error(`${response.status} ${await response.text()}`);
  return (await response.json()) as T;
};

beforeEach(async () => {
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  manager = await signIn(baseUrl, world.manager.email, world.tenantId);
  phone = await deviceClient(baseUrl, world, world.attendant);
  const { products } = await json<{ products: { id: string; presetKey: string }[] }>(
    await owner.get('/products'),
  );
  const productId = products.find((product) => product.presetKey === 'PMS')!.id;
  const tank = await json<{ id: string }>(
    await owner.post(`/stations/${world.stationId}/tanks`, {
      name: 'Tank 1',
      productId,
      capacityMilli: '33000000',
    }),
    201,
  );
  await json(
    await owner.post(`/stations/${world.stationId}/pumps`, {
      name: 'Pump 1',
      nozzles: [{ name: 'A', tankId: tank.id, startingMeter: '1000' }],
    }),
    201,
  );
  const station = await json<{ pumps: { nozzles: { id: string }[] }[] }>(
    await owner.get(`/stations/${world.stationId}`),
  );
  nozzleId = station.pumps[0]!.nozzles[0]!.id;
  await rows(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
     VALUES ($1, $2, 95000, now() - interval '9 days', $3) RETURNING id`,
    [world.tenantId, productId, world.owner.userId],
  );
});

interface Made {
  table: string;
  at: number;
  data: object;
  id?: string;
}
/** Uploads records the attendant made at those times by the phone's clock. */
async function upload(...made: Made[]): Promise<SyncUploadResult[]> {
  const entries = made.map(({ table, at, data, id }) => ({
    opId: randomBytes(8).toString('hex'),
    op: 'PUT',
    table,
    id: id ?? newId(at),
    data,
    createdAt: new Date(at).toISOString(),
    createdBy: world.attendant.userId,
  }));
  const results: SyncUploadResult[] = [];
  for (let from = 0; from < entries.length; from += 100)
    results.push(
      ...(
        await json<{ results: SyncUploadResult[] }>(
          await phone.post('/sync/upload', { entries: entries.slice(from, from + 100) }),
        )
      ).results,
    );
  return results;
}
const newId = (at: number) => uuidv7(at, randomBytes(10));
const shift = (id: string, at: number, meter = '1000'): Made => ({
  table: 'shifts',
  id,
  at,
  data: {
    attendant_id: world.attendant.userId,
    mode: 'per_transaction',
    nozzles: JSON.stringify([{ nozzle_id: nozzleId, opening_meter: meter, previous_meter: meter }]),
  },
});
/** One litre at ₦950, in cash. */
const sale = (shiftId: string, at: number, id = newId(at)): Made => ({
  table: 'fuel_sales',
  id,
  at,
  data: {
    shift_id: shiftId,
    nozzle_id: nozzleId,
    entered_as: 'litres',
    quantity_milli: '1000',
    unit_price_kobo: '95000',
    amount_kobo: '95000',
    method: 'cash',
  },
});
const closing = (shiftId: string, at: number, meter: string, cash: bigint): Made => ({
  table: 'shift_closings',
  at,
  data: {
    shift_id: shiftId,
    nozzles: JSON.stringify([{ nozzle_id: nozzleId, closing_meter: meter }]),
    declared_cash_kobo: cash.toString(),
    expected_cash_kobo: cash.toString(),
  },
});
const lines = async () =>
  (await json<SyncAttentionItem[]>(await manager.get('/sync/attention'))).map(
    ({ id, code, status, table, reason }) => ({ id, code, status, table, reason }),
  );

it('DEV-04 DEV-09 a phone 3 hours fast sells 200 times: nothing is refused, the cash agrees and a manager sees one line', async () => {
  const fast = 3 * HOUR;
  const start = Date.now() - HOUR + fast;
  const shiftId = newId(start);
  const sales = Array.from({ length: 200 }, (_, i) => sale(shiftId, start + (i + 1) * 10_000));
  const last = start + 50 * MINUTE;
  const results = await upload(
    shift(shiftId, start),
    ...sales,
    closing(shiftId, last, '1200', 19_000_000n),
  );
  expect(results.map(({ status }) => status)).toEqual(Array(202).fill('applied'));

  const [count] = await rows(
    `SELECT s.status, s.trading_day::text AS day, s.opened_at, d.variance_kobo, d.expected_cash_kobo
       FROM shifts s JOIN shift_declarations d ON d.shift_id = s.id WHERE s.tenant_id = $1`,
  );
  // The trading day is the server's, and the phone's own time stays on the record.
  expect(count).toEqual({
    status: 'closed',
    day: tradingDayOf(new Date(), DEFAULT_TRADING_DAY_START),
    opened_at: new Date(start),
    variance_kobo: '0',
    expected_cash_kobo: '19000000',
  });
  const [kept] = await rows<{ sales: string; phone: Date; server: Date }>(
    `SELECT count(*) AS sales, max(client_created_at) AS phone, max(received_at) AS server
       FROM sync_uploads WHERE tenant_id = $1 AND table_name = 'fuel_sales' AND status = 'applied'`,
  );
  expect(kept!.sales).toBe('200');
  expect(kept!.phone.getTime() - kept!.server.getTime()).toBeGreaterThan(2 * HOUR);

  const [line, ...more] = await lines();
  expect(more).toEqual([]);
  expect(line).toMatchObject({ code: 'RECORD_TIME', status: 'applied', table: 'shifts' });
  expect(line!.reason).toMatch(/^The phone's clock was 2 hours or more ahead/);
  expect(await json<{ open: number }>(await manager.get('/sync/attention/summary'))).toEqual({
    open: 1,
  });
});

it('DEV-04 a few minutes of difference are nothing to look at', async () => {
  const start = Date.now() + 4 * MINUTE;
  const shiftId = newId(start);
  await upload(shift(shiftId, start), sale(shiftId, start + 1000));
  expect(await lines()).toEqual([]);
});

it('DEV-04 DEV-09 a sale from before its shift opened counts, with one line; dealt with, the next one is a new line', async () => {
  const start = Date.now() - HOUR;
  const shiftId = newId(start);
  const results = await upload(
    shift(shiftId, start),
    sale(shiftId, start - 90 * MINUTE),
    sale(shiftId, start - 80 * MINUTE),
    sale(shiftId, start + MINUTE),
  );
  expect(results.map(({ status, code }) => [status, code])).toEqual([
    ['applied', undefined],
    ['applied', 'RECORD_TIME'],
    ['applied', undefined],
    ['applied', undefined],
  ]);
  const [line] = await lines();
  expect(line!.reason).toContain('1 hour 30 minutes before the shift or till opened');

  await json(await manager.post('/sync/attention/dealt', { ids: [line!.id] }));
  expect(await lines()).toEqual([]);
  await upload(sale(shiftId, start - 70 * MINUTE));
  expect(await lines()).toHaveLength(1);
});

it('DEV-04 SHF-09 a clock put right during the shift: it closes, its void counts, and there is one line', async () => {
  const fast = Date.now() + 2 * HOUR;
  const shiftId = newId(fast);
  const sold = sale(shiftId, fast + MINUTE);
  const now = Date.now();
  const results = await upload(
    shift(shiftId, fast),
    sold,
    sale(shiftId, fast + 2 * MINUTE),
    { table: 'fuel_sale_voids', at: now, data: { sale_id: sold.id, reason: 'wrong_amount' } },
    closing(shiftId, now, '1001', 95_000n),
  );
  expect(results.map(({ status }) => status)).toEqual(Array(5).fill('applied'));
  expect(await lines()).toHaveLength(1);
  expect(
    await rows(
      `SELECT s.status, c.closed_at = s.opened_at AS together, d.variance_kobo FROM shifts s
         JOIN shift_closings c ON c.shift_id = s.id JOIN shift_declarations d ON d.shift_id = s.id
        WHERE s.tenant_id = $1`,
    ),
  ).toEqual([{ status: 'closed', together: true, variance_kobo: '0' }]);
});
