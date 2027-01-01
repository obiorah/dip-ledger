// ADM-06, ROLE-07: a platform admin sees a business only while its owner lets them, read-only, and every look is in
// the business's audit log.
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { PlatformTenantDetail, SupportOverview } from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { SUPPORT_NAME, SUPPORT_USER_ID } from '@dip-ledger/domain';
import { READ_ONLY_ROUTES } from '../../src/billing/read-only-access.js';
import { SUPPORT_WRITES } from '../../src/platform/support-access.js';
import { newAdmin, type TestAdmin } from '../support/console.js';
import { bootApp, createWorld, signIn, type ApiClient, type World } from '../support/world.js';

const { adminUrl } = inject('testDatabase');
const HOUR = 3_600_000;
const json = async <T>(response: Response) => (await response.json()) as T;
const rows = <T extends object>(text: string, values: unknown[]) =>
  withClient(adminUrl, async (pg) => (await pg.query<T>(text, values)).rows);

let app: INestApplication;
let baseUrl: string;
let admin: TestAdmin;
let world: World;
let owner: ApiClient;

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  admin = await newAdmin(app, baseUrl);
});
afterAll(() => app?.close());
beforeEach(async () => {
  await admin.api.post('/support/leave');
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
});

/** The admin's browser on the back office's address. */
const asSupport = (method: string, path: string, body?: unknown) =>
  admin.api.request(method, path, body, { origin: process.env.APP_URL! });
const grant = async (access: 'read' | 'write', hours = 1) =>
  (await owner.post('/support/grants', { access, hours })).status;
const open = () => admin.api.post(`/platform/tenants/${world.tenantId}/support`);
const overview = async () => json<SupportOverview>(await owner.get('/support/grants'));
const audit = (like = 'support.%') =>
  rows<{ action: string; user_id: string | null; after: Record<string, unknown> | null }>(
    'SELECT action, user_id, after FROM audit_log WHERE tenant_id = $1 AND action LIKE $2 ORDER BY seq',
    [world.tenantId, like],
  );
const answer = async (response: Response) => [
  response.status,
  response.ok ? '' : (await json<{ code?: string }>(response)).code,
];

describe('ADM-06 the owner opens and closes it', () => {
  it('ADM-06 for 1, 4 or 24 hours and no other time', async () => {
    for (const hours of [0, 2, 48, '4'])
      expect((await owner.post('/support/grants', { access: 'read', hours })).status).toBe(400);
    for (const hours of [1, 4, 24]) {
      expect(await grant('read', hours)).toBe(204);
      const { read, write, grants } = await overview();
      expect(write).toBeNull();
      expect(Math.abs(Date.parse(read!) - Date.now() - hours * HOUR)).toBeLessThan(10_000);
      expect((await owner.post(`/support/grants/${grants[0]!.id}/end`)).status).toBe(204);
      expect((await overview()).read).toBeNull();
    }
    expect((await audit()).map((entry) => entry.action)).toEqual(
      [1, 4, 24].flatMap(() => ['support.granted', 'support.ended']),
    );
  });

  it('ADM-06 only the owner can, and nothing is open by itself', async () => {
    for (const person of [world.manager, world.attendant]) {
      const api = await signIn(baseUrl, person.email, world.tenantId);
      expect((await api.post('/support/grants', { access: 'read', hours: 1 })).status).toBe(403);
      expect((await api.get('/support/grants')).status).toBe(403);
    }
    expect(await answer(await open())).toEqual([409, 'SUPPORT_NOT_OPEN']);
    expect((await owner.post('/support/page-views', { page: '/' })).status).toBe(403);
  });

  it('ADM-06 two tabs at once open it once', async () => {
    const both = await Promise.all([grant('read'), grant('read', 4)]);
    expect(both.sort()).toEqual([204, 409]);
  });
});

describe('ADM-06 the admin looks in', () => {
  it('ADM-06 sees the back office of that business and is named as support in it', async () => {
    await grant('read', 4);
    const entered = await open();
    expect(entered.status).toBe(201);
    expect(await json(entered)).toEqual({ url: process.env.APP_URL });
    expect(await json(await asSupport('GET', '/me'))).toMatchObject({
      user: { name: SUPPORT_NAME, email: admin.email },
      activeTenantId: world.tenantId,
      businesses: [{ id: world.tenantId, name: world.name }],
      support: { mayWrite: false },
    });
    for (const path of [
      '/stations',
      '/staff',
      '/settings',
      '/billing',
      '/overview',
      '/audit-log',
      '/shifts/approvals',
    ])
      expect([path, (await asSupport('GET', path)).status]).toEqual([path, 200]);
    const detail = await json<PlatformTenantDetail>(
      await admin.api.get(`/platform/tenants/${world.tenantId}`),
    );
    expect(detail.support.read).not.toBeNull();
    expect(detail.support.write).toBeNull();
  });

  it('ROLE-07 logs who went in, every page and every read, where the owner can see it', async () => {
    await grant('read');
    await open();
    expect((await asSupport('POST', '/support/page-views', { page: '/staff' })).status).toBe(204);
    await asSupport('GET', '/staff');
    await asSupport('GET', '/staff');
    await asSupport('GET', `/prices?stationId=${world.stationId}`);
    await asSupport('GET', '/entitlements');
    const entries = (await audit()).slice(1);
    expect(entries.map(({ action, after }) => [action, after?.page ?? after?.read])).toEqual([
      ['support.entered', undefined],
      ['support.page', '/staff'],
      // The same address twice within a minute is one entry; the frame of the page is none.
      ['support.read', '/staff'],
      ['support.read', `/prices?stationId=${world.stationId}`],
    ]);
    for (const entry of entries)
      expect(entry).toMatchObject({
        user_id: SUPPORT_USER_ID,
        after: { platformAdmin: admin.email },
      });
    const seen = await json<{ entries: { action: string }[] }>(
      await owner.get('/audit-log?action=support.page'),
    );
    expect(seen.entries).toHaveLength(1);
    expect(
      await rows('SELECT 1 FROM platform_admin_log WHERE tenant_id = $1 AND action = $2', [
        world.tenantId,
        'tenant.support_entered',
      ]),
    ).toHaveLength(1);
  });

  it('ADM-06 every write the API has is refused, but saying which page is open', async () => {
    await grant('read');
    await open();
    const id = world.stationId;
    const wrong: string[] = [];
    for (const route of Object.keys(READ_ONLY_ROUTES)) {
      const [method, path] = route.split(' ') as [string, string];
      // Routes with no business session: the console's, signing in, sign-up, webhooks and a device's own.
      if (method === 'ALL' || PUBLIC.some((start) => path.startsWith(start))) continue;
      if (route === 'POST /support/page-views') continue;
      const [status, code] = await answer(await asSupport(method, path.replace(/:\w+/g, id), {}));
      if (status !== 403 || code !== 'SUPPORT_READ_ONLY') wrong.push(`${route}: ${status} ${code}`);
    }
    expect(wrong).toEqual([]);
    expect(await audit('support.write')).toEqual([]);
  });

  it('ADM-06 it ends with the next request when the owner takes it back', async () => {
    await grant('read', 24);
    await open();
    expect((await asSupport('GET', '/stations')).status).toBe(200);
    await owner.post(`/support/grants/${(await overview()).grants[0]!.id}/end`);
    for (const path of ['/stations', '/me'])
      expect(await answer(await asSupport('GET', path))).toEqual([401, 'SUPPORT_ENDED']);
  });

  it('ADM-06 it ends by itself when the time is up', async () => {
    await grant('read');
    await open();
    await rows(
      `UPDATE support_grants SET granted_at = now() - interval '2 hours', expires_at = now() - interval '1 second'
        WHERE tenant_id = $1`,
      [world.tenantId],
    );
    expect(await answer(await asSupport('GET', '/stations'))).toEqual([401, 'SUPPORT_ENDED']);
    expect((await overview()).read).toBeNull();
  });

  it('ADM-06 the cookie alone opens nothing, and another business stays closed', async () => {
    await grant('read');
    await open();
    const other = await createWorld(adminUrl);
    const cookie = { cookie: `dl-support=${world.tenantId}`, origin: process.env.APP_URL! };
    const plain = await fetch(`${baseUrl}/stations`, { headers: cookie });
    expect(await answer(plain)).toEqual([401, 'SUPPORT_ENDED']);
    // An owner who sets it does not reach the business either, nor falls back to their own.
    const stranger = await signIn(baseUrl, other.owner.email, other.tenantId);
    const session = stranger as ApiClient & { cookies: Map<string, string> };
    session.cookies.set('dl-support', world.tenantId);
    expect(await answer(await stranger.get('/stations'))).toEqual([401, 'SUPPORT_ENDED']);
    // The admin, pointing the cookie at a business that did not open.
    admin.api.cookies.set('dl-support', other.tenantId);
    expect(await answer(await asSupport('GET', '/stations'))).toEqual([401, 'SUPPORT_ENDED']);
    // And no page but the back office may use it.
    admin.api.cookies.set('dl-support', world.tenantId);
    expect((await admin.api.get('/stations')).status).toBe(401);
  });

  it('ADM-06 leaving forgets the business, and signing out of the console ends it', async () => {
    await grant('read');
    await open();
    expect((await asSupport('POST', '/support/leave')).status).toBe(204);
    const [status, code] = await answer(await asSupport('GET', '/stations'));
    expect([status, code === 'SUPPORT_ENDED']).toEqual([401, false]);

    const second = await newAdmin(app, baseUrl);
    await second.api.post(`/platform/tenants/${world.tenantId}/support`);
    const look = () =>
      second.api.request('GET', '/stations', undefined, { origin: process.env.APP_URL! });
    expect((await look()).status).toBe(200);
    await second.api.post('/platform/auth/sign-out');
    expect((await look()).status).toBe(401);
  });
});

describe('ADM-06 changing something needs a separate grant', () => {
  it('ADM-06 it comes after the one to look, and ends with it', async () => {
    expect(await grant('write')).toBe(409);
    await grant('read', 4);
    expect(await grant('write', 1)).toBe(204);
    const { grants } = await overview();
    await owner.post(`/support/grants/${grants.find((one) => one.access === 'read')!.id}/end`);
    expect(await overview()).toMatchObject({ read: null, write: null });
  });

  it('ADM-06 it opens the setup of the stations and nothing else, and each change is logged', async () => {
    await grant('read');
    await grant('write');
    await open();
    const path = `/stations/${world.stationId}`;
    expect((await asSupport('PATCH', path, { name: 'Mended' })).status).toBe(204);
    expect(await rows('SELECT name FROM stations WHERE id = $1', [world.stationId])).toEqual([
      { name: 'Mended' },
    ]);
    const entries = await audit('%');
    expect(entries.at(-2)).toMatchObject({
      action: 'support.write',
      after: { platformAdmin: admin.email, asked: `PATCH ${path}` },
    });
    expect(entries.at(-1)!.user_id).toBe(SUPPORT_USER_ID);
    for (const [method, refused] of [
      ['POST', '/prices'],
      ['POST', '/staff/invitations'],
      ['POST', '/support/grants'],
      ['POST', '/billing/pay'],
      ['POST', '/devices/registration-codes'],
    ] as const)
      expect([refused, ...(await answer(await asSupport(method, refused, {})))]).toEqual([
        refused,
        403,
        'SUPPORT_READ_ONLY',
      ]);
    for (const route of SUPPORT_WRITES) expect(READ_ONLY_ROUTES).toHaveProperty([route]);
  });

  it('ADM-06 the database keeps a grant as it was given', async () => {
    await grant('read');
    await expect(
      rows(
        `INSERT INTO support_grants (tenant_id, access, granted_by, expires_at)
         VALUES ($1, 'read', $2, now() + interval '25 hours')`,
        [world.tenantId, world.owner.userId],
      ),
    ).rejects.toThrow(/support_grants_hours/);
  });
});

const PUBLIC = [
  '/sign-up',
  '/platform/',
  '/invitations/',
  '/device/',
  '/billing/paystack/webhook',
  '/support/leave',
];
