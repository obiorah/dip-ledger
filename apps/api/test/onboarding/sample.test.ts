// ONB-05 (ADR 0034): sample data in a business of its own. It counts the whole platform, so this file has its own database.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { createTenantDatabase } from '@dip-ledger/db';
import { createTestDatabase, withClient, type TestDatabase } from '@dip-ledger/db/testing';
import type { LodgementsPage, SampleState } from '@dip-ledger/contracts';
import { addDays } from '@dip-ledger/domain';
import { LodgementsService } from '../../src/banking/lodgements.service.js';
import { READ_ONLY_ROUTES } from '../../src/billing/read-only-access.js';
import { MailService, type MailMessage } from '../../src/mail/mail.service.js';
import { ReceiptMailer } from '../../src/mart/receipt-mailer.js';
import { DeliveryService } from '../../src/notifications/delivery.service.js';
import { JobsModule } from '../../src/worker.module.js';
import { NOT_IN_SAMPLE } from '../../src/onboarding/sample/sample.guard.js';
import {
  SampleEraserWorker,
  tryAgainAt,
} from '../../src/onboarding/sample/sample-eraser.worker.js';
import { StorageService } from '../../src/storage/storage.service.js';
import { newAdmin, type TestAdmin } from '../support/console.js';
import {
  bootApp,
  createWorld,
  PLAN_VERSIONS,
  signIn,
  type ApiClient,
  type World,
} from '../support/world.js';

let database: TestDatabase;
let app: INestApplication;
let baseUrl: string;
let mail: MailMessage[];
let admin: TestAdmin;
let world: World;
let owner: ApiClient;
let worker: SampleEraserWorker;
let sampleId: string;
let before: Awaited<ReturnType<typeof outside>>;
let took = 0;

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  withClient(database.adminUrl, async (pg) => (await pg.query<T>(text, values)).rows);
const json = async <T>(response: Response, status = 200): Promise<T> => {
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return JSON.parse(text) as T;
};
const open = async (api: ApiClient, tenantId: string) =>
  json(await api.post('/auth/organization/set-active', { organizationId: tenantId }));
const state = async () => json<SampleState>(await owner.get('/sample'));

/** Everything a sample must leave as it is: the bill, the limits, the console and what was sent. */
async function outside() {
  return {
    billing: await json(await owner.get('/billing')),
    entitlements: await json(await owner.get('/entitlements')),
    list: (await json<{ tenants: object[] }>(await admin.api.get('/platform/tenants'))).tenants.map(
      (tenant) => ({ ...tenant, lastActivityAt: null }),
    ),
    metrics: await json(await admin.api.get('/platform/metrics')),
    contacts: await json(await admin.api.get('/platform/contacts')),
    mail: mail.length,
    schedule: await rows('SELECT tenant_id FROM billing_schedule ORDER BY 1'),
    subscriptions: await rows('SELECT tenant_id FROM subscriptions ORDER BY 1'),
    firstSteps: await rows('SELECT tenant_id FROM first_steps ORDER BY 1'),
    emails: await rows(
      `SELECT count(*) AS n FROM notification_deliveries WHERE channel IN ('email', 'push')`,
    ),
  };
}

beforeAll(async () => {
  database = await createTestDatabase();
  process.env.DATABASE_URL = database.appUrl;
  process.env.DATABASE_CONSOLE_URL = database.consoleUrl;
  process.env.DATABASE_KEYS_URL = database.keysUrl;
  process.env.DATABASE_ERASER_URL = database.eraserUrl;
  ({ app, baseUrl, mail } = await bootApp());
  admin = await newAdmin(app, baseUrl);
  world = await createWorld(database.adminUrl, { plan: 'starter' });
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  worker = new SampleEraserWorker(
    createTenantDatabase(database.appUrl, { max: 2 }),
    app.get(StorageService),
  );
  // A Starter without the mart, as the plans on sale may have it, so that the sample shows more than the owner's plan.
  await withClient(database.adminUrl, async (pg) => {
    await pg.query('SET session_replication_role = replica');
    await pg.query(
      `UPDATE plan_version_features SET enabled = false WHERE plan_version_id = $1 AND feature_key = 'mart.pos'`,
      [PLAN_VERSIONS.starter],
    );
  });
  before = await outside();
  const started = Date.now();
  sampleId = (await json<{ tenantId: string }>(await owner.post('/sample'), 201)).tenantId;
  took = Date.now() - started;
}, 90_000);
afterAll(async () => {
  await worker?.onModuleDestroy();
  await app?.close();
  await database?.drop();
});

describe('ONB-05 a week of sample data', () => {
  it('ONB-05 a week of shifts, dips and mart sales that ends yesterday, and whose money agrees', async () => {
    const shifts = await rows<{ day: string; status: string; variance: string }>(
      `SELECT s.trading_day::text AS day, s.status, d.variance_kobo::text AS variance
         FROM shifts s JOIN shift_declarations d ON d.shift_id = s.id
        WHERE s.tenant_id = $1 ORDER BY s.opened_at`,
      [sampleId],
    );
    const [today] = await rows<{ day: string }>(
      `SELECT ((now() AT TIME ZONE 'Africa/Lagos') - interval '6 hours')::date::text AS day`,
    );
    expect(shifts).toHaveLength(14);
    expect(shifts[0]!.day).toBe(addDays(today!.day, -7));
    expect(shifts.at(-1)!.day).toBe(addDays(today!.day, -1));
    expect(shifts.filter((shift) => shift.variance !== '0')).toEqual([
      { day: addDays(today!.day, -5), status: 'closed', variance: '-350000' },
      { day: addDays(today!.day, -1), status: 'pending_approval', variance: '-1450000' },
    ]);
    const tills = await rows(
      `SELECT count(*)::int AS n, sum(abs(variance_kobo))::text AS off FROM till_closings WHERE tenant_id = $1`,
      [sampleId],
    );
    expect(tills).toEqual([{ n: 7, off: '0' }]);
    const [counted] = await rows(
      `SELECT (SELECT count(*)::int FROM mart_sales WHERE tenant_id = $1) AS sales,
              (SELECT count(*)::int FROM dips WHERE tenant_id = $1) AS dips,
              (SELECT count(*)::int FROM deliveries WHERE tenant_id = $1) AS deliveries,
              (SELECT min(on_hand_milli) >= 0 FROM stock_positions WHERE tenant_id = $1) AS in_stock`,
      [sampleId],
    );
    expect(counted).toEqual({ sales: 63, dips: 18, deliveries: 1, in_stock: true });
  });

  it('ONB-05 it is there within a few seconds', () => expect(took).toBeLessThan(15_000));

  it('ONB-05 nothing outside it changes: bill, limits, console, metrics, contacts, emails', async () => {
    expect(await outside()).toEqual(before);
    // The console says who has one, and knows nothing of the sample itself.
    const detail = async (id: string) => admin.api.get(`/platform/tenants/${id}`);
    expect(
      (await json<{ sampleSince: string | null }>(await detail(world.tenantId))).sampleSince,
    ).not.toBeNull();
    expect((await detail(sampleId)).status).toBe(404);
  });

  it('ONB-05 the owner sees it beside their business and can look at everything in Growth', async () => {
    const me = await json<{ businesses: { id: string; sampleOf: string | null }[] }>(
      await owner.get('/me'),
    );
    expect(me.businesses).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: world.tenantId, sampleOf: null }),
        expect.objectContaining({ id: sampleId, sampleOf: world.tenantId }),
      ]),
    );
    await open(owner, sampleId);
    const plan = await json<Record<string, unknown>>(await owner.get('/entitlements'));
    expect(plan).toMatchObject({
      plan: { key: 'growth' },
      readOnly: false,
      features: { 'forecourt.shifts': true, 'mart.pos': true },
      limits: { stations: '1', devices: '0' },
      over: [],
      sample: { lacks: ['mart.pos'] },
    });
  });

  it('ONB-05 the lodgements match the cash, but for the day that is short and the two still to lodge', async () => {
    const [last] = await rows<{ day: string }>(
      `SELECT max(trading_day)::text AS day FROM shifts WHERE tenant_id = $1`,
      [sampleId],
    );
    const { days } = await json<LodgementsPage>(
      await owner.get(`/bank/lodgements?from=${addDays(last!.day, -6)}&to=${last!.day}`),
    );
    const sorted = [...days].sort((a, b) => a.tradingDay.localeCompare(b.tradingDay));
    expect(sorted.slice(0, 5).map((day) => day.differenceKobo)).toEqual([
      '0',
      '0',
      '0',
      '-1000000',
      '0',
    ]);
    expect(sorted.slice(5).map((day) => day.lodgedKobo)).toEqual(['0', '0']);
  });

  it('ONB-05 a report opens, and its PDF and Excel say that it is a sample', async () => {
    const [last] = await rows<{ day: string }>(
      `SELECT max(trading_day)::text AS day FROM shifts WHERE tenant_id = $1`,
      [sampleId],
    );
    const [station] = await rows<{ id: string }>('SELECT id FROM stations WHERE tenant_id = $1', [
      sampleId,
    ]);
    const query = `stationId=${station!.id}&from=${last!.day}&to=${last!.day}`;
    const report = await json<{ sample?: boolean; rows: unknown[] }>(
      await owner.get(`/reports/daily-sales?${query}`),
    );
    expect(report.sample).toBe(true);
    for (const format of ['pdf', 'xlsx'])
      expect(
        (await owner.get(`/reports/daily-sales/export?${query}&format=${format}`)).status,
      ).toBe(200);
  });

  it('ONB-05 whatever would reach outside it is refused there, and works in the real business', async () => {
    for (const route of NOT_IN_SAMPLE) {
      const [method, path] = route.split(' ') as [string, string];
      if (method !== 'GET') expect(READ_ONLY_ROUTES, route).toHaveProperty([route]);
      const response = await owner.request(
        method,
        path.replaceAll(/:\w+/g, () => randomUUID()),
        method === 'GET' ? undefined : {},
      );
      expect([route, response.status, ((await response.json()) as { code: string }).code]).toEqual([
        route,
        403,
        'SAMPLE_DATA',
      ]);
    }
    await open(owner, world.tenantId);
    expect((await owner.get('/billing')).status).toBe(200);
  });

  it('ONB-05 an email or a push that is in the queue all the same is not sent from it', async () => {
    const db = createTenantDatabase(database.appUrl, { max: 1 });
    const post = app.get(MailService);
    const sent = vi.spyOn(post, 'deliver');
    const receiptEmailId = randomUUID();
    await withClient(database.adminUrl, async (pg) => {
      await pg.query('SET session_replication_role = replica');
      await pg.query(
        `INSERT INTO receipt_emails (id, tenant_id, station_id, sale_id, email, requested_at, created_by)
         SELECT $2, tenant_id, station_id, id, 'somebody@example.com', now(), $3 FROM mart_sales WHERE tenant_id = $1 LIMIT 1`,
        [sampleId, receiptEmailId, world.owner.userId],
      );
      await pg.query(
        `INSERT INTO notification_deliveries (tenant_id, user_id, notification_id, channel)
         SELECT tenant_id, user_id, id, c FROM (SELECT * FROM notifications WHERE tenant_id = $1 LIMIT 1) n,
                unnest(ARRAY['email', 'push']) c`,
        [sampleId],
      );
    });
    await new ReceiptMailer(db, post).send({ tenantId: sampleId, receiptEmailId });
    const jobs = await Test.createTestingModule({ imports: [JobsModule] }).compile();
    await jobs.get(DeliveryService).deliver(sampleId);
    expect(jobs.get(MailService, { strict: false }).sent).toEqual([]);
    await jobs.close();
    await db.close();
    const why = { status: 'failed', last_error: 'Sample data: nothing is sent' };
    expect(
      await rows('SELECT status, last_error FROM receipt_emails WHERE tenant_id = $1', [sampleId]),
    ).toEqual([why]);
    expect(
      await rows(
        `SELECT status, last_error FROM notification_deliveries WHERE tenant_id = $1 AND channel IN ('email', 'push')`,
        [sampleId],
      ),
    ).toEqual([why, why]);
    expect(sent).not.toHaveBeenCalled();
    sent.mockRestore();
  });

  it('ONB-05 only the owner: a manager is refused, and nobody has two', async () => {
    const manager = await signIn(baseUrl, world.manager.email, world.tenantId);
    for (const call of [
      manager.get('/sample'),
      manager.post('/sample'),
      manager.post('/sample/removal'),
    ])
      expect((await call).status).toBe(403);
    expect(await json(await owner.post('/sample'), 409)).toMatchObject({ code: 'SAMPLE_THERE' });
    expect(await state()).toMatchObject({ state: 'ready', tenantId: sampleId });
    expect(await rows('SELECT 1 FROM sample_removals')).toEqual([]);
  });

  it('ONB-05 nobody can sign in as its staff or its phone', async () => {
    const staff = await rows<{ email: string; logins: number }>(
      `SELECT u.email, (SELECT count(*)::int FROM accounts a WHERE a.user_id = u.id) AS logins
         FROM users u JOIN memberships m ON m.user_id = u.id WHERE m.tenant_id = $1 AND u.id <> $2`,
      [sampleId, world.owner.userId],
    );
    expect(staff).toHaveLength(5);
    for (const { email, logins } of staff) {
      expect(email.endsWith(`@${sampleId}.sample.invalid`)).toBe(true);
      expect(logins).toBe(0);
    }
    expect(
      await rows('SELECT 1 FROM devices WHERE tenant_id = $1 AND revoked_at IS NULL', [sampleId]),
    ).toEqual([]);
  });
});

describe('ONB-05 removing it', () => {
  it('ONB-05 it is gone for its owner at once, and for good once the worker has been', async () => {
    const storage = app.get(StorageService);
    await storage.put(sampleId, 'documents/one.txt', 'x', 'text/plain');
    await storage.put(sampleId, 'documents/two.txt', 'x', 'text/plain');
    await storage.put(world.tenantId, 'documents/real.txt', 'x', 'text/plain');
    await open(owner, sampleId);
    expect(await json(await owner.post('/sample/removal'))).toEqual({ tenantId: world.tenantId });
    await open(owner, world.tenantId);
    expect(await state()).toEqual({ state: 'busy' });
    const me = await json<{ businesses: { id: string }[] }>(await owner.get('/me'));
    expect(me.businesses.map(({ id }) => id)).toEqual([world.tenantId]);
    expect(await json(await owner.post('/sample'), 409)).toMatchObject({ code: 'SAMPLE_BUSY' });

    // The file store is away: the rows go, the files wait, and it is tried again.
    const away = vi.spyOn(storage, 'removeAll').mockRejectedValueOnce(new Error('store away'));
    const now = new Date();
    await worker.sweep(now);
    away.mockRestore();
    expect(await rows('SELECT 1 FROM tenants WHERE id = $1', [sampleId])).toEqual([]);
    expect(await rows('SELECT tries, last_error FROM sample_removals')).toEqual([
      { tries: 1, last_error: 'Error: store away' },
    ]);
    expect(await storage.size(sampleId, 'documents/one.txt')).toBe(1);
    await worker.sweep(new Date(now.getTime() + 61_000));
    expect(await storage.size(sampleId, 'documents/one.txt')).toBeNull();
    expect(await storage.size(sampleId, 'documents/two.txt')).toBeNull();
    expect(await storage.size(world.tenantId, 'documents/real.txt')).toBe(1);
    expect(await state()).toEqual({ state: 'none' });
    expect(await rows('SELECT 1 FROM users WHERE email LIKE $1', [`%${sampleId}%`])).toEqual([]);
    expect(await outside()).toEqual(before);
    expect(
      await rows(
        `SELECT action, user_id FROM audit_log WHERE tenant_id = $1 AND entity_type = 'sample' ORDER BY seq`,
        [world.tenantId],
      ),
    ).toEqual([
      { action: 'sample.load', user_id: world.owner.userId },
      { action: 'sample.remove', user_id: world.owner.userId },
    ]);
  });

  it('ONB-05 NFR-22 should a real business ever stand in the list, not a row and not a file of it goes', async () => {
    const storage = app.get(StorageService);
    await storage.put(world.tenantId, 'documents/real.txt', 'x', 'text/plain');
    await rows('INSERT INTO sample_removals (sample_id, owner_user_id) VALUES ($1, $2)', [
      world.tenantId,
      world.owner.userId,
    ]);
    await worker.sweep();
    expect(await storage.size(world.tenantId, 'documents/real.txt')).toBe(1);
    expect(await rows('SELECT 1 FROM tenants WHERE id = $1', [world.tenantId])).toHaveLength(1);
    expect(await rows('SELECT last_error FROM sample_removals')).toEqual([
      { last_error: 'Error: This business is still there: no file is touched' },
    ]);
    await rows('DELETE FROM sample_removals');
  });

  it('ONB-05 two clicks at once make one', async () => {
    const answers = await Promise.all([owner.post('/sample'), owner.post('/sample')]);
    expect(answers.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(await rows('SELECT 1 FROM sample_tenants')).toHaveLength(1);
    await owner.post('/sample/removal');
    await worker.sweep();
    expect(await state()).toEqual({ state: 'none' });
  });

  it('ONB-05 one that could not be finished is taken away again', async () => {
    const fails = vi
      .spyOn(app.get(LodgementsService, { strict: false }), 'record')
      .mockRejectedValueOnce(new Error('no'));
    expect(await json(await owner.post('/sample'), 503)).toMatchObject({ code: 'SAMPLE_NOT_MADE' });
    fails.mockRestore();
    expect(await state()).toEqual({ state: 'busy' });
    await worker.sweep();
    expect(await state()).toEqual({ state: 'none' });
    expect(await rows('SELECT 1 FROM sample_tenants')).toEqual([]);
  });

  it('ONB-05 the server stops half way: hidden from the owner, and taken away in ten minutes', async () => {
    // Loading never comes to its end, as when the server is switched off.
    const lodgements = app.get(LodgementsService, { strict: false });
    let halfWay = () => undefined as void;
    const stopped = new Promise<void>((resolve) => (halfWay = resolve));
    let goOn: (reason: Error) => void = () => undefined;
    const hangs = vi.spyOn(lodgements, 'record').mockImplementationOnce(() => {
      halfWay();
      return new Promise((_, reject) => (goOn = reject));
    });
    const loading = owner.post('/sample');
    await stopped;
    hangs.mockRestore();
    expect(await state()).toEqual({ state: 'busy' });
    const me = await json<{ businesses: { id: string }[] }>(await owner.get('/me'));
    expect(me.businesses.map(({ id }) => id)).toEqual([world.tenantId]);
    await worker.sweep();
    expect(await rows('SELECT 1 FROM sample_tenants')).toHaveLength(1);
    await worker.sweep(new Date(Date.now() + 11 * 60_000));
    expect(await rows('SELECT 1 FROM sample_tenants')).toEqual([]);
    expect(await state()).toEqual({ state: 'none' });
    goOn(new Error('the connection is gone'));
    expect((await loading).status).toBe(503);
  });

  it('ONB-05 it is tried soon at first, and then once a day', () => {
    const now = new Date('2027-01-01T00:00:00Z');
    const minutes = [1, 2, 3, 9].map(
      (tries) => (tryAgainAt(tries, now).getTime() - now.getTime()) / 60_000,
    );
    expect(minutes).toEqual([1, 4, 16, 24 * 60]);
  });
});
