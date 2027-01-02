// NFR-04, ROLE-02, BIL-08: who is refused, over every endpoint and every table a device uploads to. Nobody signed in, a
// role without the permission, a role that holds it at one station alone where the whole business is asked for, and a
// business whose plan lacks the feature. What the API serves is read from its code, so a new endpoint is tried too.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { withClient } from '@dip-ledger/db/testing';
import { effectiveGrant, ROLE_KEYS, type Permission, type RoleKey } from '@dip-ledger/domain';
import { SyncHandlerRegistry } from '../../src/sync/sync-handlers.js';
import {
  client,
  createWorld,
  deviceClient,
  signIn,
  type ApiClient,
  type World,
} from '../support/world.js';
import { freshId } from './samples.js';
import { bootDiscovered, servedRoutes, type ServedRoute } from './served.js';

const FOR_EVERY_ROLE = 'expense.request';
const PUBLIC = [
  'ALL /auth/*path',
  'ALL /platform/auth/*path',
  'GET /',
  'GET /legal/:document',
  'GET /platform/me',
  'GET /sign-up',
  'GET /sync/jwks',
  'POST /billing/paystack/webhook',
  'POST /device/register',
  'POST /device/sign-in',
  'POST /invitations/accept',
  'POST /invitations/redeem-code',
  'POST /sign-up',
  'POST /sign-up/resend',
  'POST /sign-up/verify',
  'POST /support/leave',
];

let app: INestApplication;
let baseUrl: string;
let world: World;
let routes: ServedRoute[];
const adminUrl = inject('testDatabase').adminUrl;
/** One person for each role, at the world's station or for the whole business, on the web and on the device. */
const web = new Map<string, ApiClient>();
const phone = new Map<string, { api: ApiClient; userId: string }>();

beforeAll(async () => {
  ({ app, baseUrl } = await bootDiscovered());
  routes = servedRoutes(app);
  world = await createWorld(adminUrl, { label: 'refusals' });
  for (const role of ROLE_KEYS) {
    // The same person in a business of their own for each role: signed in once, and then given the role.
    const own = await createWorld(adminUrl, { label: `refusals-${role}` });
    const person = own.attendant;
    web.set(role, await signIn(baseUrl, person.email, own.tenantId));
    phone.set(role, { api: await deviceClient(baseUrl, own, person), userId: person.userId });
    await withClient(adminUrl, (admin) =>
      admin.query('UPDATE role_assignments SET role = $1, station_id = $2 WHERE id = $3', [
        role,
        role === 'owner' ? null : own.stationId,
        person.assignmentIds[0],
      ]),
    );
  }
}, 120_000);
afterAll(() => app?.close());

/** Somebody real holds `id` in no business; what comes before looking anything up is what is tried here. */
const addressed = ({ path }: ServedRoute) =>
  path.replace(/:key/g, 'daily-sales').replace(/:\w+/g, () => randomUUID());

const ask = async (api: ApiClient, route: ServedRoute, headers: Record<string, string> = {}) => {
  const body = route.method === 'GET' || route.method === 'DELETE' ? undefined : {};
  const response = await api.request(route.method, addressed(route), body, headers);
  return `${response.status} ${/"code":"([A-Z_]+)"/.exec(await response.text())?.[1] ?? ''}`.trim();
};

/** Runs over all, a few at a time, and gives what was not answered as it should be. */
async function wrong<T>(
  all: readonly T[],
  nameOf: (each: T) => string,
  answer: (each: T) => Promise<string>,
  right: string,
): Promise<string[]> {
  const found: string[] = [];
  const left = [...all];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let each = left.shift(); each !== undefined; each = left.shift()) {
        const got = await answer(each);
        if (!got.startsWith(right)) found.push(`${nameOf(each)}: ${got}`);
      }
    }),
  );
  return found.sort();
}

const atStation = (role: RoleKey, permission: Permission, station: string | null) =>
  effectiveGrant([{ role, stationId: role === 'owner' ? null : 'here' }], permission, station);

it('NFR-04 every endpoint that is not public refuses whoever is not signed in', async () => {
  const nobody = client(baseUrl);
  const ours = routes.filter(({ access }) => access !== 'public');
  expect(ours.length).toBeGreaterThan(200);
  expect(
    await wrong(
      ours,
      ({ route }) => route,
      (route) => ask(nobody, route),
      '401',
    ),
  ).toEqual([]);
  const consoles = routes.filter(({ guards }) => guards.includes('PlatformAdminGuard'));
  expect(consoles.length).toBeGreaterThan(40);
  const origin = { origin: process.env.ADMIN_URL! };
  const tries = consoles.flatMap((route) => [
    { route, who: nobody },
    { route, who: web.get('owner')! },
  ]);
  expect(
    await wrong(
      tries,
      ({ route }) => route.route,
      ({ route, who }) => ask(who, route, origin),
      '401',
    ),
  ).toEqual([]);
}, 60_000);

it('NFR-04 what is public says so here: nothing becomes public by a forgotten guard', () => {
  const open = routes.filter(
    ({ access, guards }) => access === 'public' && !guards.includes('PlatformAdminGuard'),
  );
  expect(open.map(({ route }) => route)).toEqual(PUBLIC);
});

it('ROLE-02 every endpoint with a permission refuses every role that lacks it', async () => {
  const tries = routes.flatMap((route) =>
    ROLE_KEYS.filter(
      (role) =>
        route.permission && !atStation(role, route.permission, route.companyWide ? null : 'here'),
    ).map((role) => ({ route, role })),
  );
  // Every role may ask for an expense; who may decide one is the service's check (EXP1-02, test/expenses).
  const open = routes.filter(
    ({ route, permission }) => permission && !tries.some((each) => each.route.route === route),
  );
  expect([...new Set(open.map(({ permission }) => permission))]).toEqual([FOR_EVERY_ROLE]);
  expect(tries.length).toBeGreaterThan(600);
  expect(
    await wrong(
      tries,
      ({ route, role }) => `${route.route} as ${role}`,
      ({ route, role }) => ask(web.get(role)!, route),
      '403 PERMISSION_DENIED',
    ),
  ).toEqual([]);
}, 120_000);

/** What the device was told of one upload, sent by this role. */
async function upload(role: RoleKey, table: string): Promise<string> {
  const { api, userId } = phone.get(role)!;
  const id = freshId();
  const response = await api.post('/sync/upload', {
    entries: [
      {
        opId: id,
        op: 'PUT',
        table,
        id,
        data: {},
        createdAt: new Date().toISOString(),
        createdBy: userId,
      },
    ],
  });
  const { results } = (await response.json()) as { results: { status: string; code?: string }[] };
  return `${results[0]!.status} ${results[0]!.code ?? ''}`.trim();
}

it('ROLE-02 DEV-03 every table a device uploads to refuses every role that lacks its permission', async () => {
  const registry = app.get(SyncHandlerRegistry);
  const tries = registry.tables().flatMap((table) => {
    const { permission } = registry.get(table)!;
    return ROLE_KEYS.filter((role) => permission && !atStation(role, permission, 'here')).map(
      (role) => ({ table, role }),
    );
  });
  expect(new Set(tries.map(({ table }) => table))).toEqual(
    new Set(
      registry
        .tables()
        .filter((table) => ![null, FOR_EVERY_ROLE].includes(registry.get(table)!.permission)),
    ),
  );
  expect(
    await wrong(
      tries,
      ({ table, role }) => `${table} as ${role}`,
      ({ table, role }) => upload(role, table),
      'rejected PERMISSION_DENIED',
    ),
  ).toEqual([]);
}, 60_000);

it('BIL-08 every endpoint and upload of a plan’s feature refuses a business whose plan lacks it', async () => {
  // A version below the real ones, as every test on this database does: the highest number is the one on sale.
  await withClient(adminUrl, async (admin) => {
    const version = randomUUID();
    const plan = '00000000-0000-4000-8000-000000000001';
    await admin.query(
      `INSERT INTO plan_versions (id, plan_id, version, price_per_station_kobo)
       SELECT $1, $2, min(version) - 1, 0 FROM plan_versions WHERE plan_id = $2`,
      [version, plan],
    );
    await admin.query('UPDATE subscriptions SET plan_version_id = $1 WHERE tenant_id = $2', [
      version,
      world.tenantId,
    ]);
  });
  const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  const gated = routes.filter(({ features }) => features.length > 0);
  expect(gated.length).toBeGreaterThan(100);
  expect(
    await wrong(
      gated,
      ({ route }) => route,
      (route) => ask(owner, route),
      '403 FEATURE_NOT_IN_PLAN',
    ),
  ).toEqual([]);

  // A device is refused once it was shown that the feature is gone (BR-SUB-09).
  const device = await deviceClient(baseUrl, world, world.owner);
  phone.set('owner', { api: device, userId: world.owner.userId });
  expect((await device.post('/sync/token', {})).status).toBeLessThan(300);
  expect((await device.get('/entitlements')).status).toBe(200);
  const registry = app.get(SyncHandlerRegistry);
  const tables = registry.tables().filter((table) => registry.get(table)!.entitlement);
  expect(tables.length).toBeGreaterThan(10);
  expect(
    await wrong(
      tables,
      (table) => table,
      (table) => upload('owner', table),
      'rejected FEATURE_NOT_IN_PLAN',
    ),
  ).toEqual([]);
}, 60_000);
