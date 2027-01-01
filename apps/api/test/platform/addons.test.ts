// BIL-13, ADM-05, ADM-12, BR-SUB-05 to BR-SUB-08, BR-SUB-11 (ADR 0033): add-ons, from the console to the bill.
// They and the AI cap are the whole platform's, so this file has a database of its own.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  AddonTermsInput,
  BillingOverview,
  BillingQuote,
  PayOutcome,
  PlatformAddons,
  RolloutPreview,
} from '@dip-ledger/contracts';
import { createTestDatabase, withClient, type TestDatabase } from '@dip-ledger/db/testing';
import { DAY_MS, lagosDate, lagosMidnight } from '@dip-ledger/domain';
import { BillingWorker } from '../../src/billing/billing-worker.js';
import { BillingService } from '../../src/billing/billing.service.js';
import { TENANT_DATABASE } from '../../src/database/database.module.js';
import { MailService, type MailMessage } from '../../src/mail/mail.service.js';
import { NotificationsService } from '../../src/notifications/notifications.service.js';
import { setPeriod, setPlatformDetails, useFakePaystack } from '../support/billing.js';
import { newAdmin, type TestAdmin } from '../support/console.js';
import { FakePaystack } from '../support/fake-paystack.js';
import { bootApp, createWorld, signIn, type ApiClient, type World } from '../support/world.js';

const STARTER = '00000000-0000-4000-8000-000000000001';
const GROWTH = '00000000-0000-4000-8000-000000000002';

let database: TestDatabase;
let app: INestApplication;
let baseUrl: string;
let fake: FakePaystack;
let admin: TestAdmin;
let mail: MailMessage[];
let billing: BillingService;
let worker: BillingWorker;

beforeAll(async () => {
  database = await createTestDatabase();
  process.env.DATABASE_URL = database.appUrl;
  process.env.DATABASE_CONSOLE_URL = database.consoleUrl;
  process.env.DATABASE_KEYS_URL = database.keysUrl;
  fake = await new FakePaystack().start();
  useFakePaystack(fake);
  await setPlatformDetails(database.adminUrl);
  ({ app, baseUrl, mail } = await bootApp());
  billing = app.get(BillingService);
  worker = new BillingWorker(
    app.get(TENANT_DATABASE),
    billing,
    app.get(MailService),
    app.get(NotificationsService),
  );
  admin = await newAdmin(app, baseUrl);
  // Here only add-ons give the mart till, so that what one gives can be seen.
  await sql(`UPDATE plan_version_features SET enabled = false WHERE feature_key = 'mart.pos'`);
});
afterAll(async () => {
  await app?.close();
  await fake?.stop();
  await database?.drop();
});
beforeEach(() => {
  fake.nextCharge = 'success';
});

const sql = <T extends object>(text: string, values: unknown[] = []) =>
  withClient(database.adminUrl, async (pg) => (await pg.query<T>(text, values)).rows);
const on = (
  planId: string,
  limits: AddonTermsInput['plans'][number]['limits'] = {},
  features: string[] = [],
) => ({ planId, features, limits });
const terms = (price: number, ...plans: AddonTermsInput['plans']): AddonTermsInput => ({
  pricePerStationKobo: String(price * 100),
  plans,
});
const send = async (method: 'POST' | 'PUT' | 'PATCH', path: string, body: object = {}) => {
  const answer = await admin.api.request(method, `/platform${path}`, body);
  const text = await answer.text();
  return { status: answer.status, body: (text ? JSON.parse(text) : null) as never };
};
const code = async (answer: ReturnType<typeof send>) => {
  const { status, body } = await answer;
  return [status, (body as { code: string } | null)?.code];
};
const read = async () => (await (await admin.api.get('/platform/addons')).json()) as PlatformAddons;

interface Addon {
  id: string;
  name: string;
}
/** An offered add-on of this test's own. */
async function newAddon(input: AddonTermsInput): Promise<Addon> {
  const name = `Extra ${randomUUID().slice(0, 8)}`;
  const { status, body } = await send('POST', '/addons', { name, terms: input });
  expect(status).toBe(201);
  const { id } = body as { id: string };
  await send('PATCH', `/addons/${id}`, { status: 'active' });
  return { id, name };
}
const change = async ({ id }: Addon, input: AddonTermsInput, mode = 'renewal') => ({
  basedOn: (await read()).addons.find((each) => each.id === id)!.versions[0]!.version,
  terms: input,
  mode,
});
const preview = async (addon: Addon, input: AddonTermsInput, mode?: string) =>
  (await send('POST', `/addons/${addon.id}/versions/preview`, await change(addon, input, mode)))
    .body as RolloutPreview;
const publish = async (addon: Addon, input: AddonTermsInput, mode?: string) =>
  expect(
    await send('POST', `/addons/${addon.id}/versions`, {
      ...(await change(addon, input, mode)),
      reason: 'A test of it',
    }),
  ).toEqual({ status: 204, body: null });

const today = lagosMidnight(lagosDate(new Date()));
const inDays = (n: number) => new Date(today.getTime() + n * DAY_MS);

interface Business {
  world: World;
  owner: ApiClient;
}
async function payHere(url: string): Promise<void> {
  const reference = url.split('/').pop()!;
  fake.finish(reference, 'success');
  const body = JSON.stringify(fake.event('charge.success', reference));
  await fetch(new URL('/billing/paystack/webhook', baseUrl), {
    method: 'POST',
    headers: FakePaystack.sign(body),
    body,
  });
}
/** Two stations, paid with a saved card for a period of 30 days of which 15 are left. */
async function subscriber(planKey: string): Promise<Business> {
  const world = await createWorld(database.adminUrl, { status: 'trialing' });
  const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  const { url } = (await (
    await owner.post('/billing/plan', { planKey, interval: 'monthly', method: 'card' })
  ).json()) as { url: string };
  await payHere(url);
  await setPeriod(database.adminUrl, world.tenantId, { startsAt: inDays(-15), endsAt: inDays(15) });
  return { world, owner };
}
const overview = async ({ owner }: Business) =>
  (await (await owner.get('/billing')).json()) as BillingOverview;
const buy = async ({ owner }: Business, { id }: Addon, method = 'saved') => {
  const answer = await owner.post('/billing/addons', { addonId: id, method });
  return { status: answer.status, body: (await answer.json()) as PayOutcome & { code?: string } };
};
const allowed = async ({ owner }: Business) => {
  const body = (await (await owner.get('/entitlements')).json()) as {
    features: Record<string, boolean>;
    limits: Record<string, string | null>;
  };
  return body;
};
const paid = async ({ world }: Business, kind: string) =>
  (
    await sql<{ net: string }>(
      `SELECT net_kobo AS net FROM billing_bills WHERE tenant_id = $1 AND kind = $2 AND status = 'paid'
        ORDER BY created_at`,
      [world.tenantId, kind],
    )
  ).map((row) => Number(row.net) / 100);
const mailed = async ({ world }: Business) => {
  await worker.sendNotices(world.tenantId);
  return mail.filter(
    (each) => each.to === world.owner.email && /add-on changes on/.test(each.subject),
  );
};
const told = async ({ world }: Business) =>
  (
    await sql(`SELECT 1 FROM notifications WHERE tenant_id = $1 AND type = 'plan_changed'`, [
      world.tenantId,
    ])
  ).length;

describe('BIL-13 what an add-on gives and costs', () => {
  it('BR-SUB-11 BR-SUB-05 it counts once the rest of the period is paid, with what it lists for the plan', async () => {
    const addon = await newAddon(
      terms(10_000, on(STARTER, { users: '2' }), on(GROWTH, { users: '5' }, ['mart.pos'])),
    );
    const [starter, growth] = [await subscriber('starter'), await subscriber('growth')];
    const before = Number((await allowed(starter)).limits.users);
    const offer = (await overview(starter)).addonOffers.find((each) => each.id === addon.id);
    expect(offer).toEqual({
      id: addon.id,
      name: addon.name,
      pricePerStationKobo: '1000000',
      gives: ['Users: 2 a station'],
    });

    const quoted = (await (
      await starter.owner.post('/billing/addons/quote', { addonId: addon.id })
    ).json()) as BillingQuote;
    // 2 stations at ₦10,000 for 15 of 30 days, and VAT on top.
    expect([quoted.netKobo, quoted.vatKobo, quoted.totalKobo]).toEqual([
      '1000000',
      '75000',
      '1075000',
    ]);
    expect(await buy(starter, addon)).toMatchObject({ status: 200, body: { next: 'paid' } });
    expect(await paid(starter, 'addon')).toEqual([10_000]);
    const after = await allowed(starter);
    // Starter's own limit is higher, and the most generous source wins rather than the sum.
    expect(Number(after.limits.users)).toBe(Math.max(before, 4));
    expect(after.features['mart.pos']).toBe(false);
    expect((await overview(starter)).addons).toMatchObject([
      { id: addon.id, version: 1, endsAt: null, change: null },
    ]);
    expect((await overview(starter)).addonOffers.map((each) => each.id)).not.toContain(addon.id);
    expect(await buy(starter, addon)).toMatchObject({
      status: 409,
      body: { code: 'ADDON_IN_USE' },
    });

    await buy(growth, addon);
    expect((await allowed(growth)).features['mart.pos']).toBe(true);
  });

  it('BIL-13 a feature comes from the add-on only on the plans that list it', async () => {
    const addon = await newAddon(terms(5_000, on(STARTER, {}, ['mart.pos']), on(GROWTH)));
    const business = await subscriber('starter');
    expect((await allowed(business)).features['mart.pos']).toBe(false);
    await buy(business, addon);
    expect((await allowed(business)).features['mart.pos']).toBe(true);
  });

  it('BIL-13 nothing counts before it is paid, and it is not offered on other plans or on trial', async () => {
    const addon = await newAddon(terms(5_000, on(STARTER, {}, ['mart.pos'])));
    const [starter, growth] = [await subscriber('starter'), await subscriber('growth')];
    const opened = await buy(starter, addon, 'card');
    expect(opened.body.next).toBe('redirect');
    expect((await allowed(starter)).features['mart.pos']).toBe(false);
    await payHere((opened.body as { url: string }).url);
    expect((await allowed(starter)).features['mart.pos']).toBe(true);
    expect(await buy(growth, addon)).toMatchObject({
      status: 404,
      body: { code: 'ADDON_NOT_FOUND' },
    });
    const world = await createWorld(database.adminUrl, { status: 'trialing' });
    const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
    expect(await buy({ world, owner }, addon)).toMatchObject({
      status: 409,
      body: { code: 'NO_PAID_PLAN' },
    });
  });

  it('BIL-13 BR-SUB-05 it renews with the plan until it is stopped, and works to the end of what was paid', async () => {
    const addon = await newAddon(terms(10_000, on(STARTER, {}, ['mart.pos'])));
    const business = await subscriber('starter');
    await buy(business, addon);
    expect((await overview(business)).nextPayment!.lines.map((line) => line.amountKobo)).toEqual([
      '8000000',
      '2000000',
    ]);
    await billing.run(business.world.tenantId, inDays(15));
    expect(await paid(business, 'renewal')).toEqual([100_000]);

    const stop = (cancelled: boolean) =>
      business.owner.post('/billing/addons/cancel', { addonId: addon.id, cancelled });
    expect((await stop(true)).status).toBe(200);
    const view = await overview(business);
    expect(view.addons[0]!.endsAt).toBe(view.periodEndsAt);
    expect(view.nextPayment!.lines).toHaveLength(1);
    expect((await allowed(business)).features['mart.pos']).toBe(true);
    await stop(false);
    expect((await overview(business)).nextPayment!.lines).toHaveLength(2);
    await stop(true);
    await billing.run(business.world.tenantId, new Date(view.periodEndsAt!));
    expect(await paid(business, 'renewal')).toEqual([100_000, 80_000]);
  });

  it('BIL-06 a station added pays for the add-on too', async () => {
    const addon = await newAddon(terms(10_000, on(STARTER, {}, ['mart.pos'])));
    const business = await subscriber('starter');
    await buy(business, addon);
    await sql('INSERT INTO stations (tenant_id, name) VALUES ($1, $2)', [
      business.world.tenantId,
      'Third',
    ]);
    await billing.run(business.world.tenantId);
    // ₦50,000 for half of the period.
    expect(await paid(business, 'stations')).toEqual([25_000]);
  });

  it('BIL-13 an upgrade to a plan it does not go on ends it, and says so', async () => {
    const addon = await newAddon(terms(10_000, on(STARTER, {}, ['mart.pos'])));
    const business = await subscriber('starter');
    await buy(business, addon);
    const choice = { planKey: 'growth', interval: 'monthly' };
    const quoted = (await (
      await business.owner.post('/billing/quote', choice)
    ).json()) as BillingQuote;
    expect(quoted.lines[0]!.label).toContain(`the ${addon.name} add-on ends`);
    // From ₦50,000 to ₦70,000 for 2 stations and half a period.
    expect(quoted.netKobo).toBe('2000000');
    await business.owner.post('/billing/plan', { ...choice, method: 'saved' });
    expect((await overview(business)).addons).toEqual([]);
  });
});

describe('ADM-05 BR-SUB-07 BR-SUB-08 a new version of an add-on', () => {
  it('BR-SUB-07 what only adds counts at once, with a notice and no email', async () => {
    const addon = await newAddon(terms(10_000, on(STARTER)));
    const business = await subscriber('starter');
    await buy(business, addon);
    const better = terms(8_000, on(STARTER, {}, ['mart.pos']));
    expect(await preview(addon, better)).toMatchObject({
      now: 1,
      renewal: 0,
      losses: [],
      businesses: [{ name: business.world.name, version: 1, outcome: 'now' }],
    });
    await publish(addon, better);
    for (let twice = 0; twice < 2; twice++) await billing.run(business.world.tenantId);
    expect((await allowed(business)).features['mart.pos']).toBe(true);
    expect((await overview(business)).addons[0]!.version).toBe(2);
    expect(await told(business)).toBe(1);
    expect(await mailed(business)).toEqual([]);
  });

  it('BR-SUB-08 a higher price comes at the first renewal 30 days after an email, as the preview said', async () => {
    const addon = await newAddon(terms(10_000, on(STARTER)));
    const business = await subscriber('starter');
    await buy(business, addon);
    const dearer = terms(12_000, on(STARTER));
    const seen = await preview(addon, dearer);
    expect(seen).toMatchObject({ now: 0, renewal: 1 });
    await publish(addon, dearer);
    await billing.run(business.world.tenantId);
    expect((await overview(business)).addons[0]!.change).toEqual({
      at: seen.businesses[0]!.at,
      gains: [],
      losses: ['Price: ₦10,000.00 to ₦12,000.00 a station a month'],
    });
    const mails = await mailed(business);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.text).toContain('₦10,000.00 to ₦12,000.00');
    await billing.run(business.world.tenantId, inDays(15));
    await billing.run(business.world.tenantId, new Date(seen.businesses[0]!.at!));
    expect(await paid(business, 'renewal')).toEqual([100_000, 104_000]);
  });

  it('BR-SUB-08 a grandfathered business keeps its version, and a retired add-on stays with who has it', async () => {
    const addon = await newAddon(terms(10_000, on(STARTER)));
    const business = await subscriber('starter');
    await buy(business, addon);
    await publish(addon, terms(12_000, on(STARTER)), 'grandfather');
    await send('PATCH', `/addons/${addon.id}`, { status: 'retired' });
    await billing.run(business.world.tenantId);
    for (const day of [15, 50]) await billing.run(business.world.tenantId, inDays(day));
    expect(await paid(business, 'renewal')).toEqual([100_000, 100_000]);
    expect(await mailed(business)).toEqual([]);
    const other = await subscriber('starter');
    expect((await overview(other)).addonOffers.map((each) => each.id)).not.toContain(addon.id);
  });

  it('BR-SUB-06 two admins cannot change the same version; what changes nothing or is unknown is refused', async () => {
    const first = terms(10_000, on(STARTER, { users: '2' }));
    const addon = await newAddon(first);
    const post = async (body: object) =>
      code(send('POST', `/addons/${addon.id}/versions`, { ...body, reason: 'x y z' }));
    const stale = await change(addon, terms(11_000, on(STARTER)));
    expect(await post(await change(addon, first))).toEqual([400, 'INVALID_PLAN']);
    await publish(addon, terms(12_000, on(STARTER)));
    expect(await post(stale)).toEqual([409, 'ADDON_CHANGED']);
    for (const wrong of [
      terms(1, on(STARTER, {}, ['teleport'])),
      terms(1, on(STARTER, { users: 'platform' })),
      terms(1, on(STARTER), on(STARTER)),
      terms(1, on(randomUUID())),
      terms(1),
    ])
      expect((await send('POST', '/addons', { name: 'Wrong', terms: wrong })).status).toBe(400);
  });
});

describe('ADM-12 the platform-wide AI cap', () => {
  const set = (naira: number, mode = 'renewal') =>
    send('POST', '/ai-cap', { valueKobo: String(naira * 100), mode, reason: 'A test of it' });
  const cap = async (business: Business) =>
    Number((await allowed(business)).limits.ai_monthly_cap_kobo) / 100;

  it('ADM-12 a higher cap counts at once, a lower one at a renewal after notice, and an own value never changes', async () => {
    const follows = await newAddon(terms(1_000, on(STARTER, { ai_monthly_cap_kobo: 'platform' })));
    const own = await newAddon(terms(1_000, on(STARTER, { ai_monthly_cap_kobo: '300000' })));
    const [a, b] = [await subscriber('starter'), await subscriber('starter')];
    await buy(a, follows);
    await buy(b, own);
    // For 2 stations; the platform starts at ₦10,000.
    expect([await cap(a), await cap(b)]).toEqual([20_000, 6_000]);

    expect((await set(12_000)).status).toBe(204);
    await billing.run(a.world.tenantId);
    expect([await cap(a), await cap(b)]).toEqual([24_000, 6_000]);
    expect(await told(a)).toBe(1);

    const body = { valueKobo: '400000', mode: 'renewal' };
    const seen = (await send('POST', '/ai-cap/preview', body)).body as RolloutPreview;
    expect(seen).toMatchObject({ now: 0, renewal: 1, businesses: [{ name: a.world.name }] });
    await set(4_000);
    for (const each of [a, b]) await billing.run(each.world.tenantId);
    expect(await cap(a)).toBe(24_000);
    expect((await overview(a)).addons[0]!.change).toMatchObject({
      at: seen.businesses[0]!.at,
      losses: ['AI use a month: ₦12,000.00 a station to ₦4,000.00 a station'],
    });
    expect([(await mailed(a)).length, (await mailed(b)).length]).toEqual([1, 0]);
    expect(await code(set(4_000))).toEqual([400, 'INVALID_PLAN']);

    // Who buys it now has the lower one from the start.
    const late = await subscriber('starter');
    await buy(late, follows);
    expect(await cap(late)).toBe(8_000);
  });

  it('ADM-12 ADM-11 each change is in the admin log, and the console can change no version', async () => {
    const addon = await newAddon(terms(1_000, on(STARTER)));
    await publish(addon, terms(900, on(STARTER)));
    const log = await sql<{ action: string; reason: string }>(
      `SELECT action, reason FROM platform_admin_log WHERE entity_id = $1 ORDER BY at`,
      [addon.id],
    );
    expect(log.map((row) => row.action)).toEqual([
      'addon.created',
      'addon.updated',
      'addon.version',
    ]);
    await withClient(database.consoleUrl, async (pg) => {
      for (const statement of [
        'UPDATE addon_versions SET price_per_station_kobo = 1',
        'DELETE FROM addon_version_limits',
        'UPDATE addon_version_features SET enabled = true',
        'UPDATE platform_ai_cap_versions SET value_kobo = 1',
        'DELETE FROM addons',
        "UPDATE subscription_addons SET status = 'active'",
        'SELECT outcome FROM addon_change_notices',
      ])
        await expect(pg.query(statement), statement).rejects.toThrow(/permission denied/);
    });
  });
});

describe('ADM-05 ADM-12 the admin log of add-ons and the AI cap', () => {
  const logged = (entity: string, action: string) =>
    sql<{ before: object; after: object; reason: string | null; by: string }>(
      `SELECT before, after, reason, admin_email AS by FROM platform_admin_log
        WHERE (entity_id = $1 OR entity_type = $1) AND action = $2 ORDER BY seq`,
      [entity, action],
    );

  it('ADM-05 an add-on gets another name, and its changes are logged with what they were and are', async () => {
    const addon = await newAddon(terms(1_000, on(STARTER)));
    const business = await subscriber('starter');
    const name = `Renamed ${randomUUID().slice(0, 8)}`;
    expect((await send('PATCH', `/addons/${addon.id}`, { name })).status).toBe(204);
    expect((await overview(business)).addonOffers.map((each) => each.name)).toContain(name);
    await publish(addon, terms(900, on(STARTER)));
    expect((await logged(addon.id, 'addon.updated')).at(-1)).toMatchObject({
      before: { name: addon.name, status: 'active' },
      after: { name, status: 'active' },
      by: admin.email,
    });
    expect(await logged(addon.id, 'addon.version')).toMatchObject([
      {
        before: { version: 1, pricePerStationKobo: '100000' },
        after: { version: 2, pricePerStationKobo: '90000' },
        reason: 'A test of it',
        by: admin.email,
      },
    ]);
  });

  it('ADM-12 a change of the platform-wide cap is logged with its reason, what it was and what it is', async () => {
    const was = (await read()).aiCaps[0]!.valueKobo;
    const valueKobo = String(BigInt(was) + 100_000n);
    const change = { valueKobo, mode: 'renewal', reason: 'Costs went up' };
    expect((await send('POST', '/ai-cap', change)).status).toBe(204);
    expect((await logged('platform_ai_cap', 'ai_cap.changed')).at(-1)).toMatchObject({
      before: { valueKobo: was },
      after: { valueKobo },
      reason: 'Costs went up',
      by: admin.email,
    });
  });
});
