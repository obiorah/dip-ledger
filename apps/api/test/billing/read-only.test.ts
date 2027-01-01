// BR-SUB-03, BR-SUB-09: what a business can still do while it is read-only, over HTTP and from its devices.
import type { NestExpressApplication } from '@nestjs/platform-express';
import { configureHttp, HTTP_OPTIONS } from '../../src/common/http-app.js';
import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
import { RequestMethod, type INestApplication } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { DiscoveryModule, DiscoveryService, MetadataScanner } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { SUBSCRIPTION_READ_ONLY } from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { uuidv7 } from '@dip-ledger/domain';
import { AppModule } from '../../src/app.module.js';
import { READ_ONLY_ROUTES, READ_ONLY_SYNC_TABLES } from '../../src/billing/read-only-access.js';
import { SyncHandlerRegistry } from '../../src/sync/sync-handlers.js';
import { setPeriod } from '../support/billing.js';
import { createWorld, deviceClient, signIn, type ApiClient, type World } from '../support/world.js';

const DAY = 86_400_000;
const MINUTE = 60_000;

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;
let world: World;
let owner: ApiClient;
let attendant: ApiClient;
let pms: string;
let nozzle: string;

beforeAll(async () => {
  adminUrl = inject('testDatabase').adminUrl;
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule, DiscoveryModule],
  }).compile();
  app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false, ...HTTP_OPTIONS });
  configureHttp(app as NestExpressApplication);
  await app.listen(0, '127.0.0.1');
  baseUrl = await app.getUrl();
});
afterAll(() => app?.close());

const rows = <T extends object>(text: string, values: unknown[] = [world.tenantId]) =>
  withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);
const read = async <T>(response: Response) => (await response.json()) as T;

beforeEach(async () => {
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  attendant = await deviceClient(baseUrl, world, world.attendant);
  const { products } = await read<{ products: { id: string; presetKey: string }[] }>(
    await owner.get('/products'),
  );
  pms = products.find((product) => product.presetKey === 'PMS')!.id;
  const tank = await read<{ id: string }>(
    await owner.post(`/stations/${world.stationId}/tanks`, {
      name: 'Tank 1',
      productId: pms,
      capacityMilli: '33000000',
    }),
  );
  await owner.post(`/stations/${world.stationId}/pumps`, {
    name: 'Pump 1',
    nozzles: [{ name: 'A', tankId: tank.id, startingMeter: '1000' }],
  });
  const station = await read<{ pumps: { nozzles: { id: string }[] }[] }>(
    await owner.get(`/stations/${world.stationId}`),
  );
  nozzle = station.pumps[0]!.nozzles[0]!.id;
  await rows(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
     VALUES ($1, $2, 100000, now() - interval '1 day', $3)`,
    [world.tenantId, pms, world.owner.userId],
  );
});

/** The renewal was missed more than 7 days ago. Nothing else says so: no worker has run. */
const endIt = () =>
  setPeriod(adminUrl, world.tenantId, {
    startsAt: new Date(Date.now() - 38 * DAY),
    endsAt: new Date(Date.now() - 8 * DAY),
  });
const payIt = () =>
  setPeriod(adminUrl, world.tenantId, {
    startsAt: new Date(),
    endsAt: new Date(Date.now() + 30 * DAY),
  });

async function put(table: string, data: object, at = new Date()) {
  const id = uuidv7(at.getTime(), randomBytes(10));
  const response = await attendant.post('/sync/upload', {
    entries: [
      {
        opId: randomBytes(8).toString('hex'),
        op: 'PUT',
        table,
        id,
        data,
        createdAt: at.toISOString(),
        createdBy: world.attendant.userId,
      },
    ],
  });
  const { results } = await read<{ results: { status: string; code?: string }[] }>(response);
  return { id, ...results[0]! };
}
const openShift = (at = new Date()) =>
  put(
    'shifts',
    {
      attendant_id: world.attendant.userId,
      mode: 'per_transaction',
      nozzles: JSON.stringify([
        { nozzle_id: nozzle, opening_meter: '1000', previous_meter: '1000' },
      ]),
    },
    at,
  );
const closeShift = (shiftId: string) =>
  put('shift_closings', {
    shift_id: shiftId,
    nozzles: JSON.stringify([{ nozzle_id: nozzle, closing_meter: '1000' }]),
    declared_cash_kobo: '0',
    expected_cash_kobo: '0',
  });
const KEPT = { readOnly: true, features: {} };
/** One request for a token. `stored` is what the phone kept of the answer before it. */
const sync = async (understands?: string[], stored?: { readOnly: boolean }) =>
  read<{ readOnly: boolean }>(
    await attendant.post('/sync/token', {
      ...(understands ? { understands } : {}),
      ...(stored ? { stored } : {}),
    }),
  );
/** The phone gets the answer, keeps it, and says so the next time it asks. */
const syncAndKeep = async () => {
  await sync(['read_only'], { readOnly: false });
  return sync(['read_only'], KEPT);
};

describe('the table of what is allowed', () => {
  it('BR-SUB-03 names every write the API serves, and nothing else', () => {
    const scanner = new MetadataScanner();
    const list = (value: string | string[] | undefined) => [value ?? '/'].flat();
    const writes: string[] = [];
    for (const { instance, metatype } of app.get(DiscoveryService).getControllers()) {
      if (!instance || !metatype) continue;
      const prototype = Object.getPrototypeOf(instance) as Record<string, object>;
      for (const name of scanner.getAllMethodNames(prototype)) {
        const handler = prototype[name]!;
        const paths = Reflect.getMetadata(PATH_METADATA, handler) as string | undefined;
        if (paths === undefined) continue;
        const method =
          RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod]!;
        if (method === 'GET') continue;
        for (const prefix of list(Reflect.getMetadata(PATH_METADATA, metatype) as string))
          for (const path of list(paths))
            writes.push(
              `${method} /${[prefix, path]
                .map((part) => part.replace(/^\/+|\/+$/g, ''))
                .filter(Boolean)
                .join('/')}`,
            );
      }
    }
    expect(Object.keys(READ_ONLY_ROUTES).sort()).toEqual(writes.sort());
  });

  it('BR-SUB-03 names every table a device uploads to, and nothing else', () => {
    expect(Object.keys(READ_ONLY_SYNC_TABLES).sort()).toEqual(
      app.get(SyncHandlerRegistry).tables().sort(),
    );
  });

  it('BR-SUB-03 refuses every blocked write while read-only, and lets every allowed one reach its service', async () => {
    await endIt();
    const wrong: string[] = [];
    for (const [route, access] of Object.entries(READ_ONLY_ROUTES)) {
      const [method, pattern] = route.split(' ') as [string, string];
      if (method === 'ALL' || pattern.startsWith('/sign-up')) continue;
      const path = pattern.replace(/:\w+/g, '00000000-0000-4000-8000-000000000000');
      const response = await owner.request(method, path, {});
      const { code } = (await response.json().catch(() => ({}))) as { code?: string };
      const refused = code === SUBSCRIPTION_READ_ONLY;
      if (refused !== (access === 'blocked')) wrong.push(`${route}: ${response.status} ${code}`);
    }
    expect(wrong).toEqual([]);
  });
});

describe('a read-only business', () => {
  it('BR-SUB-03 cannot change a price or order, still reads and exports, and carries on once it has paid', async () => {
    const price = { productId: pms, stationId: null, priceKobo: '120000', effectiveAt: null };
    await endIt();
    const refused = await owner.post('/prices', price);
    expect(refused.status).toBe(403);
    expect(await read(refused)).toMatchObject({ code: SUBSCRIPTION_READ_ONLY });
    for (const path of ['/products', '/stations', '/settings', '/billing', '/audit-log'])
      expect([path, (await owner.get(path)).status]).toEqual([path, 200]);
    await payIt();
    expect(await read(await owner.post('/prices', price))).not.toMatchObject({
      code: SUBSCRIPTION_READ_ONLY,
    });
  });

  it('BR-SUB-02 a trial that has ended is read-only the same moment', async () => {
    await rows(
      `UPDATE subscriptions SET status = 'trialing', trial_ends_at = now() - interval '1 second'
        WHERE tenant_id = $1`,
    );
    expect((await owner.post('/prices', {})).status).toBe(403);
    expect(await read(await owner.get('/billing'))).toMatchObject({ readOnly: true });
  });

  it('BR-SUB-03 a shift that was open can close', async () => {
    const shift = await openShift(new Date(Date.now() - 30 * MINUTE));
    expect(shift.status).toBe('applied');
    await endIt();
    expect((await syncAndKeep()).readOnly).toBe(true);
    const closed = await closeShift(shift.id);
    expect(closed).toMatchObject({ status: 'applied' });
    expect(closed.code).toBeUndefined();
  });

  it('BR-SUB-09 a shift opened before the phone knew is accepted and flagged, one opened after is refused', async () => {
    await endIt();
    // Offline since before the end: uploaded first thing when it is back.
    const before = await openShift(new Date(Date.now() - 20 * MINUTE));
    expect(before).toMatchObject({ status: 'applied', code: SUBSCRIPTION_READ_ONLY });
    expect(await closeShift(before.id)).toMatchObject({ status: 'applied' });

    await syncAndKeep();
    const after = await openShift(new Date(Date.now() + 1000));
    expect(after).toMatchObject({ status: 'rejected', code: SUBSCRIPTION_READ_ONLY });
    expect(await rows('SELECT id FROM shifts WHERE tenant_id = $1')).toEqual([{ id: before.id }]);
    // Uploaded late, but made before it knew.
    expect(await openShift(new Date(Date.now() - 10 * MINUTE))).toMatchObject({
      status: 'applied',
      code: SUBSCRIPTION_READ_ONLY,
    });
  });

  it('BR-SUB-09 a phone that never got the answer is not refused, one that kept it is', async () => {
    await endIt();
    // The server answers, and the answer is lost: the phone has kept nothing.
    expect((await sync(['read_only'], { readOnly: false })).readOnly).toBe(true);
    const honest = await openShift();
    expect(honest).toMatchObject({ status: 'applied', code: SUBSCRIPTION_READ_ONLY });
    expect(await closeShift(honest.id)).toMatchObject({ status: 'applied' });
    // It asks again, and still has nothing to show. An app that says nothing of it is not counted either.
    await sync(['read_only'], { readOnly: false });
    await sync(['read_only']);
    const second = await openShift(new Date(Date.now() + 200));
    expect(second).toMatchObject({ status: 'applied', code: SUBSCRIPTION_READ_ONLY });
    await sync(['read_only'], KEPT);
    expect(await openShift(new Date(Date.now() + 1000))).toMatchObject({
      status: 'rejected',
      code: SUBSCRIPTION_READ_ONLY,
    });
  });

  it('BR-SUB-09 an older app that ignores the notice is never refused for it', async () => {
    await endIt();
    expect((await sync()).readOnly).toBe(true);
    expect(await openShift(new Date(Date.now() + 1000))).toMatchObject({
      status: 'applied',
      code: SUBSCRIPTION_READ_ONLY,
    });
  });

  it('BR-SUB-03 after paying, and ending again, only the latest notice counts', async () => {
    await endIt();
    await syncAndKeep();
    await payIt();
    // Paid: open again even before the phone has asked.
    const first = await openShift(new Date(Date.now() - 500));
    expect(first).toMatchObject({ status: 'applied' });
    expect(first.code).toBeUndefined();
    expect(await closeShift(first.id)).toMatchObject({ status: 'applied' });
    await sync(['read_only']);
    await endIt();
    expect(await openShift(new Date(Date.now() + 1000))).toMatchObject({
      status: 'applied',
      code: SUBSCRIPTION_READ_ONLY,
    });
  });
});

describe('BR-SUB-03 what it says of orders, tills and reports', () => {
  // By name, and not through READ_ONLY_ROUTES and READ_ONLY_SYNC_TABLES: a wrong line there must fail here.
  it('BR-SUB-03 takes no new order, and still sends out its reports', async () => {
    const order = async () =>
      read<{ code?: string }>(await owner.post('/mart/purchase-orders', {}));
    expect((await order()).code).not.toBe(SUBSCRIPTION_READ_ONLY);
    await endIt();
    const refused = await owner.post('/mart/purchase-orders', {});
    expect([refused.status, await read(refused)]).toMatchObject([
      403,
      { code: SUBSCRIPTION_READ_ONLY },
    ]);

    const period = { from: '2027-01-01', to: '2027-01-01' };
    const query = new URLSearchParams(period).toString();
    expect((await owner.get(`/reports/payment-mix?${query}`)).status).toBe(200);
    const pdf = await owner.get(`/reports/payment-mix/export?${query}&format=pdf`);
    expect([pdf.status, pdf.headers.get('content-type')]).toEqual([200, 'application/pdf']);
    const later = await owner.post('/reports/payment-mix/exports', { ...period, format: 'xlsx' });
    expect(later.ok, await later.text()).toBe(true);
  });

  it('BR-SUB-03 opens no new till, and one that is open sells and closes', async () => {
    await rows(
      `INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
       VALUES ($1, $2, 'mart_cashier', $3, now() - interval '30 days')`,
      [world.tenantId, world.attendant.membershipId, world.stationId],
    );
    const { id: bread } = await read<{ id: string }>(
      await owner.post('/catalogue', { name: 'Bread', unit: 'loaf', vatStatus: 'zero_rated' }),
    );
    await rows(
      `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
       VALUES ($1, $2, 120000, now() - interval '1 day', $3)`,
      [world.tenantId, bread, world.owner.userId],
    );
    const [codes] = await rows<{ receipt: string }>(
      `SELECT s.code || '-' || d.code || '-1' AS receipt FROM devices d JOIN stations s ON s.id = d.station_id
        WHERE d.id = $1`,
      [world.device.id],
    );
    const openTill = (at: Date) =>
      put(
        'till_sessions',
        { cashier_id: world.attendant.userId, opening_float_kobo: '500000' },
        at,
      );
    const till = await openTill(new Date(Date.now() - 30 * MINUTE));
    expect(till).toMatchObject({ status: 'applied' });

    await endIt();
    // The phone keeps the answer and says so: from then on it knows.
    expect((await sync(['read_only'])).readOnly).toBe(true);
    await sync(['read_only'], KEPT);
    const sold = await put('mart_sales', {
      till_session_id: till.id,
      receipt_no: codes!.receipt,
      receipt_seq: 1,
      sale_discount_kobo: '0',
      total_kobo: '120000',
      lines: JSON.stringify([
        {
          id: randomUUID(),
          product_id: bread,
          unit_id: null,
          quantity_milli: '1000',
          unit_price_kobo: '120000',
          price_source: 'retail',
          line_discount_kobo: '0',
        },
      ]),
      payments: JSON.stringify([
        {
          id: randomUUID(),
          method: 'cash',
          amount_kobo: '120000',
          tendered_kobo: '120000',
          reference: null,
        },
      ]),
    });
    expect(sold).toMatchObject({ status: 'applied' });
    expect(sold.code).toBeUndefined();
    const closed = await put('till_closings', {
      till_session_id: till.id,
      attempt: 1,
      declared_cash_kobo: '620000',
      cash_count: null,
    });
    expect(closed).toMatchObject({ status: 'applied' });
    expect(closed.code).toBeUndefined();

    expect(await openTill(new Date(Date.now() + 1000))).toMatchObject({
      status: 'rejected',
      code: SUBSCRIPTION_READ_ONLY,
    });
  });
});
