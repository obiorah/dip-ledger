// ADM-07, ADM-08, BR-SUB-09 (ADR 0033). Metrics count the whole platform and an announcement reaches every business,
// so this file has a database of its own.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  Announcement,
  AnnouncementInput,
  BillingOverview,
  PlatformAnnouncements,
  PlatformMetrics,
  PlatformPrivacyRequests,
  PrivacyRequestInput,
} from '@dip-ledger/contracts';
import { createTestDatabase, withClient, type TestDatabase } from '@dip-ledger/db/testing';
import { DAY_MS, lagosDate } from '@dip-ledger/domain';
import { setPlatformDetails, useFakePaystack } from '../support/billing.js';
import { newAdmin, type TestAdmin } from '../support/console.js';
import { FakePaystack } from '../support/fake-paystack.js';
import { bootApp, createWorld, signIn } from '../support/world.js';

const STARTER = '00000000-0000-4000-8000-000000000001';
const GROWTH = '00000000-0000-4000-8000-000000000002';

let database: TestDatabase;
let app: INestApplication;
let baseUrl: string;
let fake: FakePaystack;
let admin: TestAdmin;

beforeAll(async () => {
  database = await createTestDatabase();
  process.env.DATABASE_URL = database.appUrl;
  process.env.DATABASE_CONSOLE_URL = database.consoleUrl;
  process.env.DATABASE_KEYS_URL = database.keysUrl;
  fake = await new FakePaystack().start();
  useFakePaystack(fake);
  await setPlatformDetails(database.adminUrl);
  ({ app, baseUrl } = await bootApp());
  admin = await newAdmin(app, baseUrl);
});
afterAll(async () => {
  await app?.close();
  await fake?.stop();
  await database?.drop();
});

const sql = <T extends object>(text: string, values: unknown[] = []) =>
  withClient(database.adminUrl, async (pg) => (await pg.query<T>(text, values)).rows);
const business = async (given: Parameters<typeof createWorld>[1]) => {
  const world = await createWorld(database.adminUrl, given);
  return { world, owner: await signIn(baseUrl, world.owner.email, world.tenantId) };
};

describe('ADM-07 metrics', () => {
  it('ADM-07 a plan paid through Paystack, a second one on trial: MRR without VAT, and who counts', async () => {
    const paying = await business({ status: 'trialing', plan: 'starter' });
    const { url } = (await (
      await paying.owner.post('/billing/plan', {
        planKey: 'starter',
        interval: 'quarterly',
        method: 'card',
      })
    ).json()) as { url: string };
    const reference = url.split('/').pop()!;
    fake.finish(reference, 'success');
    const body = JSON.stringify(fake.event('charge.success', reference));
    await fetch(new URL('/billing/paystack/webhook', baseUrl), {
      method: 'POST',
      headers: FakePaystack.sign(body),
      body,
    });
    const trying = await business({ status: 'trialing', plan: 'growth' });
    await sql(
      `UPDATE subscriptions SET trial_ends_at = now() + interval '20 days' WHERE tenant_id = $1`,
      [trying.world.tenantId],
    );
    // Its trial is over, so the period it paid for runs.
    await sql(
      `UPDATE subscriptions SET trial_ends_at = date_trunc('second', now()) WHERE tenant_id = $1`,
      [paying.world.tenantId],
    );
    await sql(
      `UPDATE billing_bills SET terms = jsonb_set(terms, '{periodStartsAt}', to_jsonb($2::text)) WHERE tenant_id = $1`,
      [paying.world.tenantId, new Date(Date.now() - 60_000).toISOString()],
    );

    const { months } = (await (await admin.api.get('/platform/metrics')).json()) as PlatformMetrics;
    expect(months).toHaveLength(1);
    expect(months[0]).toMatchObject({
      month: lagosDate(new Date()).slice(0, 7),
      running: true,
      mrrKobo: '7600000', // two stations at ₦40,000, 5% off for a quarter
      payingBusinesses: 1,
      activeBusinesses: 2,
      activeStations: 4,
      trialsEnded: 1,
      trialsConverted: 1,
      conversionBp: 10_000,
      lostBusinesses: 0,
      logoChurnBp: null,
    });
  });
});

describe('ADM-08 announcements', () => {
  const today = lagosDate(new Date());
  const inDays = (n: number) => lagosDate(new Date(Date.now() + n * DAY_MS));
  const publish = (given: Partial<AnnouncementInput> = {}) =>
    admin.api.post('/platform/announcements', {
      kind: 'banner',
      title: `Banner ${randomUUID()}`,
      body: 'We are closed on Monday.',
      planId: null,
      firstDay: today,
      lastDay: today,
      ...given,
    });
  const read = async () =>
    (await (await admin.api.get('/platform/announcements')).json()) as PlatformAnnouncements;

  it('ADM-08 reaches every business or those on one plan, from its first day, until it is stopped', async () => {
    const starter = await business({ plan: 'starter', label: 'news-s' });
    const growth = await business({ plan: 'growth', label: 'news-g' });
    const seen = async ({ owner }: typeof starter) =>
      ((await (await owner.get('/announcements')).json()) as Announcement[])
        .map(({ title }) => title)
        .sort();
    for (const given of [
      { title: 'All of you' },
      { title: 'Only Growth', planId: GROWTH, kind: 'release_note' as const },
      { title: 'Tomorrow', firstDay: inDays(1), lastDay: inDays(3) },
    ])
      expect((await publish(given)).status).toBe(204);
    expect(await seen(starter)).toEqual(['All of you']);
    expect(await seen(growth)).toEqual(['All of you', 'Only Growth']);
    // The phones keep them offline and need to know when to stop.
    const [line] = (await (await starter.owner.get('/announcements')).json()) as Announcement[];
    expect(Date.parse(line!.endsAt)).toBeGreaterThan(Date.now());

    const { announcements, plans } = await read();
    expect(plans.map(({ name }) => name)).toEqual(['Starter', 'Growth', 'Enterprise']);
    const named = (title: string) => announcements.find((each) => each.title === title)!;
    expect(named('Only Growth')).toMatchObject({ plan: 'Growth', state: 'shown' });
    expect(named('Tomorrow')).toMatchObject({ plan: null, state: 'waiting' });

    const stop = () => admin.api.post(`/platform/announcements/${named('All of you').id}/stop`, {});
    expect((await stop()).status).toBe(204);
    expect((await stop()).status).toBe(404);
    expect(await seen(starter)).toEqual([]);
    const log = await sql<{ action: string; after: { title: string } }>(
      `SELECT action, after FROM platform_admin_log WHERE entity_type = 'announcement' ORDER BY seq`,
    );
    expect(log.map(({ action }) => action)).toEqual([
      ...Array<string>(3).fill('announcement.published'),
      'announcement.stopped',
    ]);
    expect(log[3]!.after.title).toBe('All of you');
  });

  it('ADM-08 refuses days that are over or the wrong way round, and a plan that does not exist', async () => {
    expect((await publish({ firstDay: inDays(-3), lastDay: inDays(-1) })).status).toBe(400);
    expect((await publish({ firstDay: inDays(2), lastDay: inDays(1) })).status).toBe(400);
    expect((await publish({ planId: randomUUID() })).status).toBe(404);
  });

  it('ADM-08 the API can only read them, and the console can stop one but not change its words', async () => {
    const write = (url: string, text: string) =>
      withClient(url, async (pg) => {
        await expect(pg.query(text)).rejects.toThrow(/permission denied/);
      });
    await write(database.appUrl, `UPDATE announcements SET title = 'x'`);
    await write(database.appUrl, `DELETE FROM announcements`);
    await write(database.consoleUrl, `UPDATE announcements SET body = 'x'`);
    await write(database.consoleUrl, `DELETE FROM announcements`);
  });
});

describe('BR-SUB-09 less than the business has', () => {
  const entitlements = async (owner: Awaited<ReturnType<typeof signIn>>) =>
    (await (await owner.get('/entitlements')).json()) as {
      over: { key: string; used: string; allowed: string }[];
      viewOnly: string[];
    };
  /** Without the mart till, and with room for one user a station. */
  const lessFor = async (tenantId: string) => {
    const id = randomUUID();
    await sql(
      `INSERT INTO plan_versions (id, plan_id, version, price_per_station_kobo) VALUES ($1, $2, 0, 0)
       ON CONFLICT DO NOTHING`,
      [id, STARTER],
    );
    const [{ version }] = (await sql<{ version: string }>(
      'SELECT id AS version FROM plan_versions WHERE plan_id = $1 AND version = 0',
      [STARTER],
    )) as [{ version: string }];
    await sql(
      `INSERT INTO plan_version_features (plan_version_id, feature_key, enabled) VALUES
         ($1, 'forecourt.shifts', true), ($1, 'mart.pos', false) ON CONFLICT DO NOTHING`,
      [version],
    );
    await sql(
      `INSERT INTO plan_version_limits (plan_version_id, limit_key, value) VALUES
         ($1, 'users', 1), ($1, 'devices', 5), ($1, 'stations', NULL) ON CONFLICT DO NOTHING`,
      [version],
    );
    await sql('UPDATE subscriptions SET plan_version_id = $1 WHERE tenant_id = $2', [
      version,
      tenantId,
    ]);
  };

  it('BR-SUB-09 a removed feature is read-only: its records are shown, nothing new is taken', async () => {
    const { world, owner } = await business({ plan: 'starter', label: 'less' });
    await sql(
      `INSERT INTO till_sessions (id, tenant_id, station_id, cashier_id, opening_float_kobo, opened_at, trading_day,
                                  created_by, device_id)
       VALUES ($1, $2, $3, $4, 0, now(), current_date, $4, $5)`,
      [randomUUID(), world.tenantId, world.stationId, world.owner.userId, world.device.id],
    );
    expect(await entitlements(owner)).toMatchObject({ viewOnly: [] });
    await lessFor(world.tenantId);

    expect(await entitlements(owner)).toMatchObject({ viewOnly: ['mart.pos'] });
    expect((await owner.get('/mart/suppliers')).status).toBe(200);
    const refused = await owner.post('/mart/suppliers', { name: 'New one' });
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain('FEATURE_NOT_IN_PLAN');
    const view = (await (await owner.get('/billing')).json()) as BillingOverview;
    expect(view).toMatchObject({ features: { 'mart.pos': false }, viewOnly: ['mart.pos'] });
  });

  it('BIL-08 a feature the business never used stays closed, also for looking', async () => {
    const { world, owner } = await business({ plan: 'starter', label: 'never' });
    await lessFor(world.tenantId);
    expect(await entitlements(owner)).toMatchObject({ viewOnly: [] });
    expect((await owner.get('/mart/suppliers')).status).toBe(403);
  });

  it('BR-SUB-09 above a lowered limit everyone goes on working, and nobody can be added', async () => {
    const { world, owner } = await business({ plan: 'starter', label: 'over' });
    expect((await entitlements(owner)).over).toEqual([]);
    await lessFor(world.tenantId);
    const { over } = await entitlements(owner);
    expect(over).toMatchObject([{ key: 'users', allowed: '2' }]);
    expect(Number(over[0]!.used)).toBeGreaterThan(2);
    const manager = await signIn(baseUrl, world.manager.email, world.tenantId);
    expect((await manager.get('/entitlements')).status).toBe(200);
    const refused = await owner.post('/staff/invitations', {
      name: 'One too many',
      roles: [{ role: 'pump_attendant', stationId: world.stationId }],
    });
    expect(await refused.text()).toContain('PLAN_LIMIT_REACHED');
  });
});

describe('NFR-08 requests about personal data', () => {
  const today = lagosDate(new Date());
  const daysAgo = (n: number) => lagosDate(new Date(Date.now() - n * DAY_MS));
  const add = (given: Partial<PrivacyRequestInput> = {}) =>
    admin.api.post('/platform/privacy-requests', {
      kind: 'copy',
      personName: 'Bola Ade',
      contact: 'bola@example.com',
      business: 'Sunrise Fuels',
      details: 'Everything you have about me.',
      receivedOn: today,
      ...given,
    });
  const read = async () =>
    (await (await admin.api.get('/platform/privacy-requests')).json()) as PlatformPrivacyRequests;

  it('NFR-08 lists who asked, what, the day and the day it is due, the first one due on top, and who dealt with it', async () => {
    expect((await add()).status).toBe(204);
    expect(
      (await add({ kind: 'erase', personName: 'Late One', receivedOn: daysAgo(31) })).status,
    ).toBe(204);
    const { open } = await read();
    expect(open.map(({ personName, kind, daysLeft }) => [personName, kind, daysLeft])).toEqual([
      ['Late One', 'erase', -1],
      ['Bola Ade', 'copy', 30],
    ]);
    expect(open[0]!.dueOn).toBe(daysAgo(1));
    const answer = (text: string) =>
      admin.api.post(`/platform/privacy-requests/${open[0]!.id}/answer`, { answer: text });
    expect((await answer('')).status).toBe(400);
    expect((await answer('Removed on the same day.')).status).toBe(204);
    // Written once.
    expect((await answer('Something else.')).status).toBe(404);
    const after = await read();
    expect(after.open).toHaveLength(1);
    expect(after.answered).toMatchObject([
      {
        personName: 'Late One',
        answer: 'Removed on the same day.',
        answeredBy: admin.email,
        daysLeft: null,
      },
    ]);
  });

  it('NFR-08 the console’s log, which never changes, says that it happened and not about whom', async () => {
    const log = await sql<{ action: string; admin_email: string; after: object }>(
      `SELECT action, admin_email, after FROM platform_admin_log WHERE entity_type = 'privacy_request' ORDER BY seq`,
    );
    expect(log.map(({ action }) => action)).toEqual([
      'privacy_request.added',
      'privacy_request.added',
      'privacy_request.answered',
    ]);
    expect(JSON.stringify(log.map(({ after }) => after))).not.toMatch(
      /Bola|Late One|bola@|Everything/,
    );
  });

  it('NFR-08 refuses a day that is still to come, and the API’s own role cannot read the list', async () => {
    expect((await add({ receivedOn: daysAgo(-1) })).status).toBe(400);
    const refused = (url: string, text: string) =>
      withClient(url, async (pg) => {
        await expect(pg.query(text)).rejects.toThrow(/permission denied/);
      });
    await refused(database.appUrl, `SELECT * FROM privacy_requests`);
    await refused(database.consoleUrl, `UPDATE privacy_requests SET due_on = '2030-01-01'`);
    await refused(database.consoleUrl, `DELETE FROM privacy_requests`);
  });
});
