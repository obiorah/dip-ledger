// ADM-02 to ADM-04, ADM-09, ADM-11, ONB-06, BR-SUB-11: what a platform admin sees of a business and does to it.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type {
  BillingOverview,
  LicenceUpload,
  PlatformLicence,
  PlatformSettings,
  PlatformTenantDetail,
  PlatformTenantList,
  StationLicence,
} from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { DAY_MS, lagosDate, lagosMidnight } from '@dip-ledger/domain';
import { BillingWorker } from '../../src/billing/billing-worker.js';
import { BillingService } from '../../src/billing/billing.service.js';
import { TENANT_DATABASE } from '../../src/database/database.module.js';
import { MailService, type MailMessage } from '../../src/mail/mail.service.js';
import { NotificationsService } from '../../src/notifications/notifications.service.js';
import { newStation, setPeriod, setPlatformDetails, useFakePaystack } from '../support/billing.js';
import { newAdmin, type TestAdmin } from '../support/console.js';
import { FakePaystack } from '../support/fake-paystack.js';
import { bootApp, createWorld, signIn, type ApiClient, type World } from '../support/world.js';

const { adminUrl } = inject('testDatabase');
const PDF = new Uint8Array(Buffer.from('%PDF-1.7\nA licence'));
const inDays = (n: number, from = new Date()) => lagosDate(new Date(from.getTime() + n * DAY_MS));
const endOf = (day: string) => new Date(lagosMidnight(day).getTime() + DAY_MS);

let app: INestApplication;
let baseUrl: string;
let mail: MailMessage[];
let fake: FakePaystack;
let admin: TestAdmin;
let billing: BillingService;
let worker: BillingWorker;
let world: World;
let owner: ApiClient;

beforeAll(async () => {
  fake = await new FakePaystack().start();
  useFakePaystack(fake);
  await setPlatformDetails(adminUrl);
  ({ app, baseUrl, mail } = await bootApp());
  admin = await newAdmin(app, baseUrl);
  billing = app.get(BillingService);
  worker = new BillingWorker(
    app.get(TENANT_DATABASE),
    billing,
    app.get(MailService),
    app.get(NotificationsService),
  );
});
afterAll(async () => {
  await app?.close();
  await fake?.stop();
});
beforeEach(async () => {
  fake.charges.length = 0;
  world = await createWorld(adminUrl, { status: 'trialing' });
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
});

const rows = <T extends object>(text: string, values: unknown[] = [world.tenantId]) =>
  withClient(adminUrl, async (pg) => (await pg.query<T>(text, values)).rows);
const json = async <T>(response: Response) => (await response.json()) as T;
const detail = async () =>
  json<PlatformTenantDetail>(await admin.api.get(`/platform/tenants/${world.tenantId}`));
const list = async (filters: Record<string, string>) =>
  json<PlatformTenantList>(
    await admin.api.get(`/platform/tenants?${new URLSearchParams(filters).toString()}`),
  );
const act = async (path: string, body: object) => {
  const answer = await admin.api.post(`/platform/tenants/${world.tenantId}${path}`, body);
  return [answer.status, answer.status === 204 ? '' : (await json<{ code: string }>(answer)).code];
};
const entitlements = async () =>
  json<{
    readOnly: boolean;
    features: Record<string, boolean>;
    limits: Record<string, string | null>;
  }>(await owner.get('/entitlements'));
const mailsTo = (email: string) => mail.filter((message) => message.to === email);

describe('ADM-02 ADM-03 looking at a business', () => {
  it('ADM-02 lists name, plan, status, stations, users, created, last activity, trial end and verification', async () => {
    await rows(
      `UPDATE subscriptions SET trial_ends_at = now() + interval '20 days' WHERE tenant_id = $1`,
    );
    const { tenants, total } = await list({ q: world.name });
    expect(total).toBe(1);
    expect(tenants[0]).toMatchObject({
      id: world.tenantId,
      name: world.name,
      plan: 'Growth',
      status: 'trialing',
      stations: 2,
      users: 3,
      verification: 'unverified',
    });
    expect(tenants[0]!.lastActivityAt).not.toBeNull();
    expect(tenants[0]!.trialEndsAt).not.toBeNull();
  });

  it('ADM-02 each column filters', async () => {
    const today = inDays(0);
    await rows(
      `UPDATE subscriptions SET trial_ends_at = now() + interval '20 days' WHERE tenant_id = $1`,
    );
    const q = world.name;
    const cases: [Record<string, string>, Record<string, string>][] = [
      [{ plan: 'growth' }, { plan: 'starter' }],
      [{ status: 'trialing' }, { status: 'suspended' }],
      [{ verification: 'unverified' }, { verification: 'verified' }],
      [{ stationsMin: '2', stationsMax: '2' }, { stationsMin: '3' }],
      [{ usersMax: '3' }, { usersMax: '2' }],
      [{ createdFrom: today, createdTo: today }, { createdTo: inDays(-1) }],
      [{ activeFrom: inDays(-1) }, { activeFrom: inDays(1) }],
      [{ trialEndsTo: inDays(21) }, { trialEndsTo: inDays(5) }],
    ];
    for (const [fits, misses] of cases) {
      expect([fits, (await list({ q, ...fits })).total]).toEqual([fits, 1]);
      expect([misses, (await list({ q, ...misses })).total]).toEqual([misses, 0]);
    }
    expect((await admin.api.get('/platform/tenants?status=nothing')).status).toBe(400);
  });

  it('ADM-03 shows metadata, billing and counts, and no figure of the business itself', async () => {
    await rows(
      `INSERT INTO shifts (id, tenant_id, station_id, attendant_id, mode, trading_day, opened_at, created_by)
       VALUES (gen_random_uuid(), $1, $2, $3, 'per_transaction', current_date, now(), $3)`,
      [world.tenantId, world.stationId, world.attendant.userId],
    );
    expect(await detail()).toMatchObject({
      name: world.name,
      usage: { shifts: 1, sales: 0, devices: 1 },
      contacts: [
        { name: world.owner.name, email: world.owner.email, roles: ['owner'] },
        { name: world.manager.name, email: world.manager.email, roles: ['station_manager'] },
      ],
    });
    expect((await admin.api.get(`/platform/tenants/${randomUUID()}`)).status).toBe(404);
  });
});

describe('ADM-04 what an admin does', () => {
  it('ADM-04 extends a trial to the end of a day, for the owner to see who and why', async () => {
    await rows(
      `UPDATE subscriptions SET trial_ends_at = now() - interval '2 days' WHERE tenant_id = $1`,
    );
    expect((await entitlements()).readOnly).toBe(true);
    const lastDay = inDays(14);
    expect(await act('/trial', { lastDay, reason: 'They were ill' })).toEqual([204, '']);
    expect((await entitlements()).readOnly).toBe(false);
    expect((await detail()).trialEndsAt).toBe(endOf(lastDay).toISOString());
    expect(await act('/trial', { lastDay: inDays(3), reason: 'Shorter' })).toEqual([
      409,
      'TRIAL_NOT_EXTENDED',
    ]);
    const audit = await rows<{ after: { platformAdmin: string }; reason: string }>(
      `SELECT after, reason FROM audit_log WHERE tenant_id = $1 AND action = 'platform.trial_extended'`,
    );
    expect(audit).toMatchObject([
      { after: { platformAdmin: admin.email }, reason: 'They were ill' },
    ]);
    expect((await detail()).log).toMatchObject([
      { action: 'tenant.trial_extended', admin: admin.email, reason: 'They were ill' },
    ]);
  });

  it('ADM-04 a reason is always asked for', async () => {
    for (const [path, body] of [
      ['/trial', { lastDay: inDays(14) }],
      ['/coupon', { code: 'PILOT50' }],
      ['/suspension', { suspended: true }],
      ['/overrides', { key: 'mart.pos' }],
    ] as const)
      expect([path, (await act(path, { ...body, reason: ' ' }))[0]]).toEqual([path, 400]);
  });

  it('ADM-04 BIL-14 applies a coupon to the business', async () => {
    const code = `ADM-${randomUUID().slice(0, 8).toUpperCase()}`;
    await rows(
      `INSERT INTO coupons (code, kind, percent_bp, months) VALUES ($1, 'percent', 5000, 6)`,
      [code],
    );
    expect(await act('/coupon', { code, reason: 'Pilot' })).toEqual([204, '']);
    expect((await detail()).coupon).toMatchObject({ code, monthsLeft: 6 });
    expect((await act('/coupon', { code, reason: 'Again' }))[0]).toBe(409);
  });

  it('ADM-04 a suspended business is read-only at once, is not charged, and works again at once', async () => {
    const start = lagosMidnight(inDays(-30));
    await setPeriod(adminUrl, world.tenantId, {
      startsAt: start,
      endsAt: new Date(start.getTime() + 29 * DAY_MS),
    });
    await rows(
      `INSERT INTO billing_authorizations (tenant_id, mode, code_encrypted, email, channel)
       VALUES ($1, 'test', 'v1.sealed', 'x@example.com', 'card')`,
    );
    expect((await owner.post('/stations', newStation('S1'))).status).toBe(201);

    expect(await act('/suspension', { suspended: true, reason: 'Fraud check' })).toEqual([204, '']);
    const refused = await owner.post('/stations', newStation('S2'));
    expect([refused.status, await json(refused)]).toMatchObject([
      403,
      { code: 'SUBSCRIPTION_READ_ONLY', message: expect.stringContaining('suspended') as string },
    ]);
    expect((await owner.get('/stations')).status).toBe(200);
    const pay = await owner.post('/billing/plan', { planKey: 'starter', interval: 'monthly' });
    expect([pay.status, (await json<{ code: string }>(pay)).code]).toEqual([
      409,
      'BUSINESS_SUSPENDED',
    ]);
    const seen = await json<BillingOverview>(await owner.get('/billing'));
    expect(seen.suspended).toEqual({ reason: 'Fraud check' });
    await billing.run(world.tenantId);
    expect(fake.charges).toEqual([]);
    expect((await detail()).bills).toEqual([]);
    expect(await act('/suspension', { suspended: true, reason: 'Twice' })).toEqual([
      409,
      'NOTHING_TO_CHANGE',
    ]);

    expect(await act('/suspension', { suspended: false, reason: 'All clear' })).toEqual([204, '']);
    expect((await owner.post('/stations', newStation('S3'))).status).toBe(201);
    await worker.sendNotices(world.tenantId);
    await worker.sendNotices(world.tenantId);
    expect(mailsTo(world.owner.email).map(({ subject }) => subject)).toEqual([
      'Your Dip Ledger business is suspended',
      'Your Dip Ledger business works again',
    ]);
    expect(mailsTo(world.owner.email)[0]!.text).toContain('Fraud check');
  });

  it('ADM-04 a suspension and its end are in both logs, with who and why', async () => {
    await act('/suspension', { suspended: true, reason: 'Fraud check' });
    await act('/suspension', { suspended: false, reason: 'All clear' });
    const steps = [
      { action: 'suspended', reason: 'Fraud check', before: false, after: true },
      { action: 'reactivated', reason: 'All clear', before: true, after: false },
    ];
    expect(
      await rows(
        `SELECT action, reason, before, after FROM audit_log
          WHERE tenant_id = $1 AND entity_type = 'subscription' ORDER BY seq`,
      ),
    ).toEqual(
      steps.map(({ action, reason, before, after }) => ({
        action: `platform.${action}`,
        reason,
        before: { suspended: before },
        after: { suspended: after, platformAdmin: admin.email },
      })),
    );
    expect((await detail()).log.reverse()).toMatchObject(
      steps.map(({ action, reason }) => ({
        action: `tenant.${action}`,
        admin: admin.email,
        reason,
      })),
    );
  });

  it('BIL-03 ADM-04 notes a yearly transfer that arrived, and refuses another amount', async () => {
    await rows(
      `INSERT INTO platform_settings (key, value) VALUES ('bank_name', 'Test Bank'),
         ('bank_account_name', 'Test Platform Ltd'), ('bank_account_number', '0000000000')
       ON CONFLICT (key) DO NOTHING`,
      [],
    );
    const chosen = await owner.post('/billing/plan', {
      planKey: 'starter',
      interval: 'annual',
      method: 'transfer',
    });
    expect(chosen.status).toBe(200);
    const [bill] = (await detail()).bills;
    expect(bill!.transferReference).toMatch(/./);
    const arrived = (amountKobo: string) =>
      act(`/transfers/${bill!.id}`, { amountKobo, bankReference: 'FT-2027-001' });
    expect((await arrived('100'))[0]).toBe(409);
    expect(await arrived(bill!.totalKobo)).toEqual([204, '']);
    const after = await detail();
    expect(after).toMatchObject({ status: 'active', interval: 'annual', bills: [] });
    expect(after.invoices).toHaveLength(1);
    expect(after.log[0]).toMatchObject({
      action: 'tenant.transfer_received',
      after: { bankReference: 'FT-2027-001' },
    });
  });
});

describe('ADM-11 BR-SUB-11 overrides', () => {
  it('ADM-11 gives a feature and a limit on top of the plan, until its last day', async () => {
    const starter = await createWorld(adminUrl, { plan: 'starter' });
    world = starter;
    // Every plan on sale has the mart till, so this one is made without it, numbered below the real ones.
    await rows(
      `WITH version AS (
         INSERT INTO plan_versions (plan_id, version, price_per_station_kobo)
         SELECT plan_id, min(version) - 1, 0 FROM plan_versions
          WHERE plan_id = '00000000-0000-4000-8000-000000000001' GROUP BY plan_id RETURNING id),
       limits AS (
         INSERT INTO plan_version_limits (plan_version_id, limit_key, value) SELECT id, 'users', 15 FROM version)
       UPDATE subscriptions SET plan_version_id = (SELECT id FROM version) WHERE tenant_id = $1`,
    );
    owner = await signIn(baseUrl, world.owner.email, world.tenantId);
    expect((await entitlements()).features['mart.pos']).toBe(false);
    const lastDay = inDays(30);
    expect(
      await act('/overrides', { key: 'mart.pos', lastDay, reason: 'Trial of the mart' }),
    ).toEqual([204, '']);
    // 2 stations at 40 each, in place of the plan's 15.
    expect(await act('/overrides', { key: 'users', value: '40', reason: 'Agreed' })).toEqual([
      204,
      '',
    ]);
    const now = await entitlements();
    expect(now.features['mart.pos']).toBe(true);
    expect(now.limits.users).toBe('80');

    const overrides = (await detail()).overrides;
    expect(overrides).toMatchObject([
      { text: 'Mart till', reason: 'Trial of the mart', expiresAt: endOf(lastDay).toISOString() },
      { text: 'Users: 40 a station', expiresAt: null },
    ]);
    const seen = await json<BillingOverview>(await owner.get('/billing'));
    expect(seen.overrides).toHaveLength(2);

    // It ends by itself, with no job needed, and by hand.
    await rows(
      `UPDATE tenant_overrides SET expires_at = now() WHERE tenant_id = $1 AND key = 'mart.pos'`,
    );
    expect((await entitlements()).features['mart.pos']).toBe(false);
    const end = `/overrides/${overrides[1]!.id}/end`;
    expect(await act(end, { reason: 'Over' })).toEqual([204, '']);
    expect((await entitlements()).limits.users).toBe('30');
    expect((await act(end, { reason: 'Twice' }))[0]).toBe(404);
  });

  it('ADM-11 giving one and ending it are in both logs, with who and why', async () => {
    const lastDay = inDays(30);
    await act('/overrides', { key: 'users', value: '40', lastDay, reason: 'Agreed' });
    const [given] = (await detail()).overrides;
    await act(`/overrides/${given!.id}/end`, { reason: 'Over' });
    const gives = { gives: 'Users: 40 a station', expiresAt: endOf(lastDay).toISOString() };
    const platformAdmin = admin.email;
    expect(
      await rows(
        `SELECT action, entity_id, reason, before, after FROM audit_log
          WHERE tenant_id = $1 AND entity_type = 'tenant_override' ORDER BY seq`,
      ),
    ).toMatchObject([
      {
        action: 'platform.override_added',
        entity_id: given!.id,
        reason: 'Agreed',
        after: { ...gives, platformAdmin },
      },
      {
        action: 'platform.override_ended',
        entity_id: given!.id,
        reason: 'Over',
        before: gives,
        after: { platformAdmin },
      },
    ]);
    expect((await detail()).log.reverse()).toMatchObject([
      { action: 'tenant.override_added', admin: admin.email, reason: 'Agreed' },
      { action: 'tenant.override_ended', admin: admin.email, reason: 'Over' },
    ]);
  });

  it('ADM-11 refuses what is no feature or limit, a day gone by, and a limit without a number', async () => {
    for (const body of [
      { key: 'free.money' },
      { key: 'mart.pos', value: '5' },
      { key: 'users' },
      { key: 'mart.pos', lastDay: inDays(-1) },
    ])
      expect([body, await act('/overrides', { ...body, reason: 'Test' })]).toEqual([
        body,
        [400, 'INVALID_OVERRIDE'],
      ]);
  });

  it('ADM-11 tells the owner 14 days before it ends, once', async () => {
    await rows(
      `UPDATE subscriptions SET trial_ends_at = now() + interval '90 days' WHERE tenant_id = $1`,
    );
    const lastDay = inDays(40);
    expect(
      (await act('/overrides', { key: 'users', value: '40', lastDay, reason: 'Agreed' }))[0],
    ).toBe(204);
    const told = () =>
      rows<{ params: Record<string, string> }>(
        `SELECT params FROM notifications WHERE tenant_id = $1 AND type = 'plan_extra_ending'`,
      );
    await billing.run(world.tenantId, new Date(endOf(lastDay).getTime() - 15 * DAY_MS));
    expect(await told()).toEqual([]);
    const due = new Date(endOf(lastDay).getTime() - 14 * DAY_MS);
    await billing.run(world.tenantId, due);
    await billing.run(world.tenantId, new Date(due.getTime() + DAY_MS));
    expect(await told()).toHaveLength(1);
  });
});

describe('ONB-06 licences', () => {
  const path = () => `/stations/${world.stationId}/licence`;
  const input = { contentType: 'application/pdf', sizeBytes: PDF.length };
  const status = async () => (await json<StationLicence>(await owner.get(path()))).status;
  async function send(bytes: Uint8Array, said: object = input) {
    const asked = await owner.post(`${path()}/upload`, said);
    expect(asked.status).toBe(200);
    const upload = await json<LicenceUpload>(asked);
    const put = await fetch(upload.uploadUrl, {
      method: 'PUT',
      headers: upload.headers,
      body: Buffer.from(bytes),
    });
    return { upload, put, stored: await owner.post(path(), { ...said, id: upload.id }) };
  }
  const waiting = async () =>
    (await json<PlatformLicence[]>(await admin.api.get('/platform/licences'))).find(
      (licence) => licence.tenantId === world.tenantId,
    );
  const decide = async (id: string, body: object) =>
    (await admin.api.post(`/platform/licences/${id}/decision`, body)).status;

  it('ONB-06 the owner sends it, an admin opens it by a short link and rejects it, another is verified', async () => {
    expect(await status()).toBe('unverified');
    expect((await send(PDF)).stored.status).toBe(200);
    expect(await status()).toBe('pending');
    const first = await waiting();
    expect(first).toMatchObject({ tenantName: world.name, status: 'pending' });

    const { url } = await json<{ url: string }>(
      await admin.api.get(`/platform/licences/${first!.id}/file`),
    );
    expect(Number(new URL(url).searchParams.get('X-Amz-Expires'))).toBeLessThanOrEqual(300);
    expect(new Uint8Array(await (await fetch(url)).arrayBuffer())).toEqual(PDF);

    expect(await decide(first!.id, { decision: 'rejected' })).toBe(400);
    expect(await decide(first!.id, { decision: 'rejected', reason: 'It has expired' })).toBe(204);
    expect(await json(await owner.get(path()))).toMatchObject({
      status: 'rejected',
      reason: 'It has expired',
      mayUpload: true,
    });
    expect(await decide(first!.id, { decision: 'verified' })).toBe(409);

    await send(PDF);
    expect(await decide((await waiting())!.id, { decision: 'verified' })).toBe(204);
    expect(await status()).toBe('verified');
    expect(await waiting()).toBeUndefined();
    // The other station has none, so the business as a whole is not verified.
    expect((await detail()).verification).toBe('unverified');
    expect((await detail()).log.map(({ action }) => action)).toEqual([
      'tenant.licence_verified',
      'tenant.licence_rejected',
      'tenant.licence_opened',
    ]);
    await worker.sendNotices(world.tenantId);
    await worker.sendNotices(world.tenantId);
    expect(mailsTo(world.owner.email)).toHaveLength(2);
  });

  it('ONB-06 the file is judged by what it is, and by its real size', async () => {
    const html = new Uint8Array(Buffer.from('<html><script>'));
    const said = { contentType: 'application/pdf', sizeBytes: html.length };
    expect((await send(html, said)).stored.status).toBe(400);
    const large = await owner.post(`${path()}/upload`, {
      ...input,
      sizeBytes: 10 * 1024 * 1024 + 1,
    });
    expect(large.status).toBe(400);
    const other = await owner.post(`${path()}/upload`, { ...input, contentType: 'text/html' });
    expect(other.status).toBe(400);
    const longer = await send(new Uint8Array([...PDF, 1, 2, 3]));
    expect([longer.put.ok, longer.stored.status]).toEqual([false, 400]);
    expect(await status()).toBe('unverified');
  });

  it('ONB-06 only the owner sends one; the manager sees where it stands', async () => {
    const manager = await signIn(baseUrl, world.manager.email, world.tenantId);
    expect(await json(await manager.get(path()))).toMatchObject({ mayUpload: false });
    expect((await manager.post(`${path()}/upload`, input)).status).toBe(403);
  });
});

describe('ADM-09 platform settings', () => {
  const settings = async () => json<PlatformSettings>(await admin.api.get('/platform/settings'));

  it('ADM-09 keeps the company’s details, and logs what changed', async () => {
    const { company } = await settings();
    const billing_email = `billing-${randomUUID().slice(0, 8)}@example.com`;
    const put = (body: object) => admin.api.request('PUT', '/platform/settings/company', body);
    expect((await put({ ...company, billing_email: 'no address' })).status).toBe(400);
    expect((await put({ ...company, billing_email })).status).toBe(204);
    expect((await settings()).company.billing_email).toBe(billing_email);
    const log = await json<{ action: string; after: object }[]>(
      await admin.api.get('/platform/log'),
    );
    const entry = log.find(
      ({ action, after }) =>
        action === 'settings.company' && JSON.stringify(after).includes(billing_email),
    );
    expect(entry!.after).toEqual({ billing_email });
  });

  it('ADM-09 a VAT rate is added for a later day and never changed', async () => {
    const add = async (from: string, rateBp: number) =>
      (await admin.api.post('/platform/settings/vat-rates', { from, rateBp, reason: 'New law' }))
        .status;
    expect(await add(inDays(0), 1000)).toBe(400);
    // Far ahead: the other tests share this database.
    expect(await add('2099-01-01', 900)).toBe(204);
    expect(await add('2099-01-01', 1000)).toBe(204);
    const rates = (await settings()).vatRates;
    expect(rates.slice(0, 2).map(({ rateBp }) => rateBp)).toEqual([1000, 900]);
    expect(rates.find(({ current }) => current)!.rateBp).toBe(750);
  });

  it('ADM-09 DEV-12 sets the lowest app version from a day on', async () => {
    const add = async (body: object) =>
      (await admin.api.post('/platform/settings/min-app-versions', { reason: 'Old sync', ...body }))
        .status;
    expect(await add({ version: 'two' })).toBe(400);
    expect(await add({ version: '1.2.0', from: inDays(-1) })).toBe(400);
    expect(await add({ version: '1.2.0', from: '2099-01-01' })).toBe(204);
    expect((await settings()).minAppVersions[0]).toMatchObject({
      version: '1.2.0',
      current: false,
    });
  });
});
