// ADM-05, ADM-10, BIL-01, BIL-09, BR-SUB-06 to BR-SUB-10 (ADR 0033): the plan editor, and how a change reaches each
// business. Plans are the whole platform's, so this file has a database of its own.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  BillingOverview,
  PlanTermsInput,
  PlatformPlans,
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
});
afterAll(async () => {
  await app?.close();
  await fake?.stop();
  await database?.drop();
});

const sql = <T extends object>(text: string, values: unknown[] = []) =>
  withClient(database.adminUrl, async (pg) => (await pg.query<T>(text, values)).rows);
const TERMS: PlanTermsInput = {
  pricePerStationKobo: '5000000',
  features: ['forecourt.shifts', 'mart.pos'],
  limits: {
    stations: null,
    users: '20',
    devices: '10',
    ai_monthly_cap_kobo: '0',
    storage_gb: '10',
    api_calls_per_day: '0',
  },
};
const terms = (over: Partial<PlanTermsInput> = {}, limits: PlanTermsInput['limits'] = {}) => ({
  ...TERMS,
  ...over,
  limits: { ...TERMS.limits, ...limits },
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
const read = async () => (await (await admin.api.get('/platform/plans')).json()) as PlatformPlans;
const planOf = async (id: string) => (await read()).plans.find((plan) => plan.id === id)!;

/** An offered plan of this test's own. */
async function newPlan(input = TERMS, name = `Plan ${randomUUID().slice(0, 8)}`) {
  const { body } = await send('POST', '/plans', { name, terms: input });
  const { id } = body as { id: string };
  await send('PATCH', `/plans/${id}`, { status: 'active' });
  return { id, name, key: name.toLowerCase().replace(' ', '-') };
}
type Plan = Awaited<ReturnType<typeof newPlan>>;
const change = async (plan: Plan, input: PlanTermsInput, mode = 'renewal') => {
  const basedOn = (await planOf(plan.id)).versions[0]!.version;
  return { basedOn, terms: input, mode };
};
const preview = async (plan: Plan, input: PlanTermsInput, mode?: string) =>
  (await send('POST', `/plans/${plan.id}/versions/preview`, await change(plan, input, mode)))
    .body as RolloutPreview;
const publish = async (plan: Plan, input: PlanTermsInput, mode?: string) =>
  expect(
    await send('POST', `/plans/${plan.id}/versions`, {
      ...(await change(plan, input, mode)),
      reason: 'A test of it',
    }),
  ).toEqual({ status: 204, body: null });

const today = lagosMidnight(lagosDate(new Date()));
const inDays = (n: number) => new Date(today.getTime() + n * DAY_MS);

interface Business {
  world: World;
  owner: ApiClient;
}
/** Pays for the plan with a saved card, and renews in 10 days. */
async function subscriber(plan: Plan, coupon?: string): Promise<Business> {
  const world = await createWorld(database.adminUrl, { status: 'trialing' });
  const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  const chosen = (await (
    await owner.post('/billing/plan', {
      planKey: plan.key,
      interval: 'monthly',
      method: 'card',
      coupon,
    })
  ).json()) as { url: string };
  const reference = chosen.url.split('/').pop()!;
  fake.finish(reference, 'success');
  const body = JSON.stringify(fake.event('charge.success', reference));
  await fetch(new URL('/billing/paystack/webhook', baseUrl), {
    method: 'POST',
    headers: FakePaystack.sign(body),
    body,
  });
  await setPeriod(database.adminUrl, world.tenantId, { startsAt: inDays(-20), endsAt: inDays(10) });
  return { world, owner };
}
const overview = async ({ owner }: Business) =>
  (await (await owner.get('/billing')).json()) as BillingOverview;
const version = async ({ world }: Business) =>
  (
    await sql<{ on: string }>(
      `SELECT p.name || ' v' || v.version AS on FROM subscriptions s
         JOIN plan_versions v ON v.id = s.plan_version_id JOIN plans p ON p.id = v.plan_id
        WHERE s.tenant_id = $1`,
      [world.tenantId],
    )
  )[0]!.on;
const renewals = async ({ world }: Business) =>
  (
    await sql<{ net: string }>(
      `SELECT net_kobo AS net FROM billing_bills WHERE tenant_id = $1 AND kind = 'renewal' AND status = 'paid'
        ORDER BY created_at`,
      [world.tenantId],
    )
  ).map((row) => row.net);
const told = async ({ world }: Business) =>
  (
    await sql<{ params: unknown }>(
      `SELECT params FROM notifications WHERE tenant_id = $1 AND type = 'plan_changed'`,
      [world.tenantId],
    )
  ).length;
const mailed = async ({ world }: Business) => {
  await worker.sendNotices(world.tenantId);
  return mail.filter(
    (each) => each.to === world.owner.email && /plan changes on/.test(each.subject),
  );
};

let plan: Plan;
beforeEach(async () => {
  fake.nextCharge = 'success';
  plan = await newPlan();
});

describe('ADM-05 BIL-01 the plans', () => {
  it('BIL-01 a new plan is a draft nobody can choose, until it is offered', async () => {
    const name = `Draft ${randomUUID().slice(0, 8)}`;
    const { body } = await send('POST', '/plans', { name, terms: TERMS });
    const { id } = body as { id: string };
    const business = await subscriber(plan);
    const offered = async () => (await overview(business)).plans.map((each) => each.name);
    expect(await offered()).not.toContain(name);
    expect((await send('PATCH', `/plans/${id}`, { status: 'active' })).status).toBe(204);
    expect(await offered()).toContain(name);
    expect(await code(send('POST', '/plans', { name, terms: TERMS }))).toEqual([
      409,
      'PLAN_EXISTS',
    ]);
  });

  it('BR-SUB-10 a retired plan takes nobody new, and who is on it stays and renews', async () => {
    const [on, other] = [await subscriber(plan), await subscriber(await newPlan())];
    await send('PATCH', `/plans/${plan.id}`, { status: 'retired' });
    expect((await overview(on)).plans.map((each) => each.name)).toContain(plan.name);
    expect((await overview(other)).plans.map((each) => each.name)).not.toContain(plan.name);
    const answer = await other.owner.post('/billing/plan', {
      planKey: plan.key,
      interval: 'monthly',
      method: 'card',
    });
    expect(answer.status).toBe(404);
    await billing.run(on.world.tenantId, inDays(10));
    expect(await renewals(on)).toEqual(['10000000']);
  });

  it('ADM-05 the order is the one people see, and an old page cannot overwrite it', async () => {
    const ids = (await read()).plans.map((each) => each.id).reverse();
    expect((await send('PUT', '/plans/order', { ids })).status).toBe(204);
    expect((await read()).plans.map((each) => each.id)).toEqual(ids);
    expect(await code(send('PUT', '/plans/order', { ids: ids.slice(1) }))).toEqual([
      409,
      'PLANS_CHANGED',
    ]);
  });

  it('BIL-01 ADM-05 a plan gets another name, which its businesses see, but not one that is taken', async () => {
    const business = await subscriber(plan);
    const name = `Renamed ${randomUUID().slice(0, 8)}`;
    expect((await send('PATCH', `/plans/${plan.id}`, { name })).status).toBe(204);
    expect((await overview(business)).plan.name).toBe(name);
    const { name: taken } = await newPlan();
    expect(await code(send('PATCH', `/plans/${plan.id}`, { name: taken }))).toEqual([
      409,
      'PLAN_EXISTS',
    ]);
    expect((await planOf(plan.id)).name).toBe(name);
  });

  it('BIL-12 every limit must be said, and only what the code knows', async () => {
    const missing = Object.fromEntries(
      Object.entries(TERMS.limits).filter(([key]) => key !== 'users'),
    );
    for (const wrong of [
      { ...TERMS, limits: missing },
      { ...TERMS, features: ['teleport'] },
      { ...TERMS, limits: { ...TERMS.limits, pumps: '1' } },
      { ...TERMS, pricePerStationKobo: '-1' },
    ])
      expect((await send('POST', '/plans', { name: 'Wrong', terms: wrong })).status).toBe(400);
  });

  it('BR-SUB-06 two admins cannot both change the same version, and a change that changes nothing is refused', async () => {
    const stale = { ...(await change(plan, terms({}, { users: '30' }))), reason: 'Second' };
    await publish(plan, terms({}, { users: '25' }));
    expect(await code(send('POST', `/plans/${plan.id}/versions`, stale))).toEqual([
      409,
      'PLAN_CHANGED',
    ]);
    const same = { ...(await change(plan, terms({}, { users: '25' }))), reason: 'Same' };
    expect(await code(send('POST', `/plans/${plan.id}/versions`, same))).toEqual([
      400,
      'INVALID_PLAN',
    ]);
  });

  it('BR-SUB-06 the console’s role can add a version, and change or remove none', async () => {
    await withClient(database.consoleUrl, async (pg) => {
      for (const statement of [
        'UPDATE plan_versions SET price_per_station_kobo = 1',
        'DELETE FROM plan_versions',
        'UPDATE plan_version_limits SET value = 1',
        'UPDATE plan_version_features SET enabled = true',
        'DELETE FROM plans',
        'UPDATE plan_rollouts SET reason = NULL',
        'UPDATE coupons SET percent_bp = 1',
        'UPDATE subscriptions SET plan_version_id = NULL',
      ])
        await expect(pg.query(statement), statement).rejects.toThrow(/permission denied/);
    });
  });
});

describe('ADM-05 what a new version does', () => {
  it('BR-SUB-07 what only adds reaches every subscriber at once, with a notice in the app and no email', async () => {
    const business = await subscriber(plan);
    const better = terms({ pricePerStationKobo: '4500000' }, { users: '25' });
    expect(await preview(plan, better)).toMatchObject({
      now: 1,
      renewal: 0,
      losses: [],
      businesses: [{ name: business.world.name, outcome: 'now', at: null }],
    });
    expect(await version(business)).toBe(`${plan.name} v1`);
    await publish(plan, better);
    await billing.run(business.world.tenantId);
    await billing.run(business.world.tenantId);
    expect(await version(business)).toBe(`${plan.name} v2`);
    expect(await told(business)).toBe(1);
    expect(await mailed(business)).toEqual([]);
    await billing.run(business.world.tenantId, inDays(10));
    expect(await renewals(business)).toEqual(['9000000']);
  });

  it('BR-SUB-08 a higher price comes at the first renewal 30 days after an email, as the preview said', async () => {
    const business = await subscriber(plan);
    const dearer = terms({ pricePerStationKobo: '6000000' });
    const seen = await preview(plan, dearer);
    expect(seen).toMatchObject({ now: 0, renewal: 1, businesses: [{ outcome: 'renewal' }] });
    await publish(plan, dearer);
    await billing.run(business.world.tenantId);
    expect(await version(business)).toBe(`${plan.name} v1`);
    const { change: coming } = await overview(business);
    expect(coming).toMatchObject({
      at: seen.businesses[0]!.at,
      losses: ['Price: ₦50,000.00 to ₦60,000.00 a station a month'],
    });
    const mails = await mailed(business);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.text).toContain('₦50,000.00 to ₦60,000.00');
    expect(await told(business)).toBe(1);

    // In 10 days the notice is not 30 days old, so that renewal is at the old price.
    await billing.run(business.world.tenantId, inDays(10));
    expect(await version(business)).toBe(`${plan.name} v1`);
    await billing.run(business.world.tenantId, new Date(coming!.at));
    expect(await renewals(business)).toEqual(['10000000', '12000000']);
    expect(await version(business)).toBe(`${plan.name} v2`);
    expect((await overview(business)).change).toBeNull();
  });

  it('BR-SUB-08 a grandfathered business keeps its version for good, and a new one gets the latest', async () => {
    const old = await subscriber(plan);
    const fewer = terms({}, { users: '10' });
    expect(await preview(plan, fewer, 'grandfather')).toMatchObject({ stays: 1, renewal: 0 });
    await publish(plan, fewer, 'grandfather');
    for (const day of [0, 10, 41]) await billing.run(old.world.tenantId, inDays(day));
    expect(await version(old)).toBe(`${plan.name} v1`);
    expect(await mailed(old)).toEqual([]);
    expect(await version(await subscriber(plan))).toBe(`${plan.name} v2`);
  });

  it('BR-SUB-08 a second change before the first has come replaces it', async () => {
    const business = await subscriber(plan);
    await publish(plan, terms({ pricePerStationKobo: '6000000' }));
    await billing.run(business.world.tenantId);
    await publish(plan, terms({ pricePerStationKobo: '5500000' }));
    await billing.run(business.world.tenantId);
    const { change: coming } = await overview(business);
    expect(coming!.losses).toEqual(['Price: ₦50,000.00 to ₦55,000.00 a station a month']);
    await billing.run(business.world.tenantId, inDays(10));
    await billing.run(business.world.tenantId, new Date(coming!.at));
    expect(await renewals(business)).toEqual(['10000000', '11000000']);
  });
});

describe('ADM-10 moving businesses', () => {
  const ids = async (from: Plan, to: Plan) => ({
    fromVersionId: (await planOf(from.id)).versions[0]!.id,
    toVersionId: (await planOf(to.id)).versions[0]!.id,
  });

  it('ADM-10 BR-SUB-10 everybody on a retired plan goes to another at a renewal, with notice', async () => {
    const [business, bystander] = [await subscriber(plan), await subscriber(await newPlan())];
    const to = await newPlan(terms({ pricePerStationKobo: '7000000' }));
    const move = await ids(plan, to);
    expect(await code(send('POST', '/plan-moves/preview', move))).toEqual([400, 'INVALID_PLAN']);
    await send('PATCH', `/plans/${plan.id}`, { status: 'retired' });
    const seen = (await send('POST', '/plan-moves/preview', move)).body as RolloutPreview;
    expect(seen.businesses.map((each) => each.name)).toEqual([business.world.name]);
    expect((await send('POST', '/plan-moves', { ...move, reason: 'Plan ends' })).status).toBe(204);
    for (const each of [business, bystander]) await billing.run(each.world.tenantId);
    expect(await told(bystander)).toBe(0);
    expect(await mailed(business)).toHaveLength(1);
    await billing.run(business.world.tenantId, inDays(10));
    await billing.run(business.world.tenantId, new Date(seen.businesses[0]!.at!));
    expect(await version(business)).toBe(`${to.name} v1`);
    expect(await renewals(business)).toEqual(['10000000', '14000000']);
  });
});

describe('ADM-10 what a move says, and where it can go', () => {
  it('ADM-10 the preview says what each business gains and loses', async () => {
    const business = await subscriber(plan);
    const to = await newPlan(terms({ pricePerStationKobo: '7000000' }, { users: '25' }));
    await send('PATCH', `/plans/${plan.id}`, { status: 'retired' });
    const move = {
      fromVersionId: (await planOf(plan.id)).versions[0]!.id,
      toVersionId: (await planOf(to.id)).versions[0]!.id,
    };
    const change = {
      gains: ['Users: 20 a station to 25 a station'],
      losses: ['Price: ₦50,000.00 to ₦70,000.00 a station a month'],
    };
    expect((await send('POST', '/plan-moves/preview', move)).body).toMatchObject({
      ...change,
      renewal: 1,
      businesses: [{ name: business.world.name, outcome: 'renewal', ...change }],
    });
  });

  it('ADM-10 those who kept an old version can be moved to the newest one of the same plan', async () => {
    const business = await subscriber(plan);
    const fewer = terms({}, { users: '10' });
    await publish(plan, fewer, 'grandfather');
    await billing.run(business.world.tenantId);
    expect(await mailed(business)).toEqual([]);
    const [newest, old] = (await planOf(plan.id)).versions;
    const move = { fromVersionId: old!.id, toVersionId: newest!.id };
    const seen = (await send('POST', '/plan-moves/preview', move)).body as RolloutPreview;
    expect((await send('POST', '/plan-moves', { ...move, reason: 'One version' })).status).toBe(
      204,
    );
    await billing.run(business.world.tenantId);
    expect(await mailed(business)).toHaveLength(1);
    await billing.run(business.world.tenantId, inDays(10));
    expect(await version(business)).toBe(`${plan.name} v1`);
    await billing.run(business.world.tenantId, new Date(seen.businesses[0]!.at!));
    expect(await version(business)).toBe(`${plan.name} v2`);
  });
});

describe('ADM-05 BIL-09 the trial and coupons', () => {
  it('BIL-09 a coupon is made once, taken, and ended for everybody else', async () => {
    const coupon = { code: `half-${randomUUID().slice(0, 6)}`, percentBp: 5000, months: 2 };
    expect((await send('POST', '/coupons', coupon)).status).toBe(204);
    expect(await code(send('POST', '/coupons', coupon))).toEqual([409, 'COUPON_EXISTS']);
    const made = (await read()).coupons.find((each) => each.code === coupon.code.toUpperCase())!;
    expect(made).toMatchObject({ percentBp: 5000, months: 2, active: true, redemptions: 0 });
    const business = await subscriber(plan, coupon.code);
    expect((await send('POST', `/coupons/${made.id}/end`)).status).toBe(204);
    const late = await subscriber(await newPlan());
    const refused = await late.owner.post('/billing/quote', {
      planKey: plan.key,
      interval: 'monthly',
      coupon: coupon.code,
    });
    expect([refused.status, await refused.json()]).toMatchObject([
      404,
      { code: 'COUPON_NOT_VALID' },
    ]);
    await billing.run(business.world.tenantId, inDays(10));
    expect(await renewals(business)).toEqual(['5000000']);
  });

  it('ADM-05 the length of the trial is what the sign-up page says', async () => {
    const shown = async () => (await fetch(new URL('/sign-up', baseUrl))).json();
    expect(await shown()).toEqual({ trialDays: 30 });
    expect((await send('PUT', '/settings/trial', { days: 45 })).status).toBe(204);
    expect(await shown()).toEqual({ trialDays: 45 });
    expect((await send('PUT', '/settings/trial', { days: 0 })).status).toBe(400);
  });

  it('ADM-11 each change is in the admin log with its reason', async () => {
    await publish(plan, terms({}, { users: '21' }));
    const [entry] = await sql(
      `SELECT action, reason, before, after FROM platform_admin_log WHERE entity_id = $1 AND action = 'plan.version'`,
      [plan.id],
    );
    expect(entry).toMatchObject({
      reason: 'A test of it',
      before: { version: 1, limits: { users: '20' } },
      after: { version: 2, limits: { users: '21' } },
    });
  });
});

it('ADM-05 each change of plans, coupons and the trial is in the admin log, with what it was and is', async () => {
  const [{ last }] = (await sql<{ last: string }>(
    'SELECT coalesce(max(seq), 0)::text AS last FROM platform_admin_log',
  )) as [{ last: string }];
  const name = `Logged ${randomUUID().slice(0, 8)}`;
  await send('PATCH', `/plans/${plan.id}`, { name });
  await send('PATCH', `/plans/${plan.id}`, { status: 'retired' });
  const before = (await read()).plans;
  const order = [...before].reverse();
  await send('PUT', '/plans/order', { ids: order.map((each) => each.id) });
  const { trialDays } = (await (await admin.api.get('/platform/settings')).json()) as {
    trialDays: number;
  };
  await send('PUT', '/settings/trial', { days: trialDays + 1 });
  await send('PUT', '/settings/trial', { days: trialDays });
  const coupon = `LOG-${randomUUID().slice(0, 8).toUpperCase()}`;
  await send('POST', '/coupons', { code: coupon, percentBp: 2500, months: 3 });
  const made = (await read()).coupons.find((each) => each.code === coupon)!;
  await send('POST', `/coupons/${made.id}/end`);

  const names = (plans: readonly { name: string }[]) => plans.map((each) => each.name).join(', ');
  expect(
    await sql(
      'SELECT action, admin_email AS by, entity_id, before, after FROM platform_admin_log WHERE seq > $1 ORDER BY seq',
      [last],
    ),
  ).toMatchObject(
    [
      {
        action: 'plan.updated',
        entity_id: plan.id,
        before: { name: plan.name, status: 'active' },
        after: { name, status: 'active' },
      },
      {
        action: 'plan.updated',
        entity_id: plan.id,
        before: { name, status: 'active' },
        after: { name, status: 'retired' },
      },
      {
        action: 'plan.reordered',
        before: { order: names(before) },
        after: { order: names(order) },
      },
      {
        action: 'settings.trial_days',
        before: { days: trialDays },
        after: { days: trialDays + 1 },
      },
      {
        action: 'settings.trial_days',
        before: { days: trialDays + 1 },
        after: { days: trialDays },
      },
      {
        action: 'coupon.created',
        entity_id: coupon,
        after: { code: coupon, percentBp: 2500, months: 3 },
      },
      { action: 'coupon.ended', entity_id: coupon },
    ].map((entry) => ({ ...entry, by: admin.email })),
  );
});

it('ADM-09 a new VAT rate counts for the bills of a plan from its day on', async () => {
  const business = await subscriber(plan);
  const from = lagosDate(inDays(5));
  expect(
    (await send('POST', '/settings/vat-rates', { from, rateBp: 1000, reason: 'New law' })).status,
  ).toBe(204);
  await billing.run(business.world.tenantId, inDays(10));
  // Two stations at ₦50,000: 7.5% on the first bill, 10% on the renewal after the change.
  expect(
    await sql(
      `SELECT kind, vat_rate_bp AS rate, vat_kobo AS vat FROM billing_bills
        WHERE tenant_id = $1 AND status = 'paid' ORDER BY created_at`,
      [business.world.tenantId],
    ),
  ).toEqual([
    { kind: 'subscribe', rate: 750, vat: '750000' },
    { kind: 'renewal', rate: 1000, vat: '1000000' },
  ]);
});
