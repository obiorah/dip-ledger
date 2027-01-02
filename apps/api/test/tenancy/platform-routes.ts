// ADR 0031: the platform console's routes serve every tenant to a platform admin and nothing to anybody else. Each
// is called without a session, as a tenant's owner from the app and with the console's address, and as a device.
import { randomUUID } from 'node:crypto';
import { client } from '../support/world.js';
import type { RouteEntry, TwoTenants } from './routes.js';
import { withClient } from '@dip-ledger/db/testing';
import type { RouteChecks } from './mart-routes.js';

const admin = (method: string, path: string, body?: object): RouteEntry => ({
  access: 'admin',
  refusals: async ({ baseUrl, ownerA, deviceA, a }: TwoTenants) => {
    const url = path.replace(':id', a.tenantId).replace(/:\w+/g, randomUUID());
    const fromConsole = { origin: process.env.ADMIN_URL! };
    const failures: string[] = [];
    for (const [who, api, headers] of [
      ['nobody', client(baseUrl), fromConsole],
      ['the owner', ownerA, {}],
      ['the owner with the console’s origin', ownerA, fromConsole],
      ['a device', deviceA, fromConsole],
    ] as const) {
      const { status } = await api.request(method, url, body, headers);
      if (status !== 401 && status !== 403) failures.push(`${method} ${path} as ${who}: ${status}`);
    }
    return failures;
  },
});
const get = (path: string) => [`GET ${path}`, admin('GET', path)] as const;
const write = (path: string, method = 'POST') =>
  [`${method} ${path}`, admin(method, path, {})] as const;

export const PLATFORM_ROUTES: Record<string, RouteEntry> = {
  'POST /support/leave': {
    access: 'public',
    reason: 'Forgets a cookie of this browser; it reads and changes nothing',
  },
  'GET /platform/me': { access: 'public', reason: 'Answers a platform admin about themself' },
  'ALL /platform/auth/*path': { access: 'public', reason: 'Signing in to the platform console' },
  ...Object.fromEntries([
    get('/platform/tenants'),
    get('/platform/tenants/:id'),
    write('/platform/tenants/:id/trial'),
    write('/platform/tenants/:id/coupon'),
    write('/platform/tenants/:id/transfers/:billId'),
    write('/platform/tenants/:id/suspension'),
    write('/platform/tenants/:id/support'),
    write('/platform/tenants/:id/overrides'),
    write('/platform/tenants/:id/overrides/:overrideId/end'),
    get('/platform/contacts'),
    write('/platform/contacts/export'),
    get('/platform/licences'),
    get('/platform/licences/:id/file'),
    write('/platform/licences/:id/decision'),
    get('/platform/log'),
    get('/platform/plans'),
    write('/platform/plans'),
    write('/platform/plans/order', 'PUT'),
    write('/platform/plans/:id', 'PATCH'),
    write('/platform/plans/:id/versions/preview'),
    write('/platform/plans/:id/versions'),
    write('/platform/plan-moves/preview'),
    write('/platform/plan-moves'),
    get('/platform/addons'),
    write('/platform/addons'),
    write('/platform/addons/order', 'PUT'),
    write('/platform/addons/:id', 'PATCH'),
    write('/platform/addons/:id/versions/preview'),
    write('/platform/addons/:id/versions'),
    write('/platform/ai-cap/preview'),
    write('/platform/ai-cap'),
    get('/platform/metrics'),
    get('/platform/announcements'),
    write('/platform/announcements'),
    write('/platform/announcements/:id/stop'),
    get('/platform/privacy-requests'),
    write('/platform/privacy-requests'),
    write('/platform/privacy-requests/:id/answer'),
    write('/platform/coupons'),
    write('/platform/coupons/:id/end'),
    get('/platform/settings'),
    write('/platform/settings/trial', 'PUT'),
    write('/platform/settings/sign-up-emails', 'PUT'),
    write('/platform/settings/company', 'PUT'),
    get('/platform/settings/providers'),
    write('/platform/settings/providers/paystack', 'PUT'),
    write('/platform/settings/providers/email', 'PUT'),
    write('/platform/settings/providers/paystack/back'),
    write('/platform/settings/providers/email/back'),
    write('/platform/settings/providers/paystack/check'),
    write('/platform/settings/providers/email/test'),
    write('/platform/settings/vat-rates'),
    write('/platform/settings/min-app-versions'),
  ]),
};

/** ONB-06: the owner of A at B's station. */
export function licenceRoutes({ refused, unchanged }: RouteChecks): Record<string, RouteEntry> {
  const file = { contentType: 'application/pdf', sizeBytes: 100 };
  const ofB = async ({ adminUrl, b }: TwoTenants) => {
    const id = randomUUID();
    await withClient(adminUrl, (pg) =>
      pg.query(
        `INSERT INTO station_licences (id, tenant_id, station_id, object_path, content_type, size_bytes, uploaded_by)
         VALUES ($1, $2, $3, $4, 'application/pdf', 100, $5)`,
        [id, b.tenantId, b.stationId, `licences/${id}.pdf`, b.owner.userId],
      ),
    );
    return id;
  };
  const write = (suffix: string): RouteEntry => ({
    access: 'tenant',
    crossTenant: async (env) => {
      const id = await ofB(env);
      const path = `/stations/${env.b.stationId}/licence${suffix}`;
      return unchanged(
        env,
        'SELECT count(*) AS value FROM station_licences WHERE tenant_id = $1',
        [env.b.tenantId],
        async () => refused(await env.ownerA.post(path, { ...file, id }), env.b, `POST ${path}`),
      );
    },
  });
  return {
    'GET /stations/:id/licence': {
      access: 'tenant',
      crossTenant: async (env) => {
        await ofB(env);
        const answer = await env.ownerA.get(`/stations/${env.b.stationId}/licence`);
        return refused(answer, env.b, 'GET /stations/:id/licence');
      },
    },
    'POST /stations/:id/licence/upload': write('/upload'),
    'POST /stations/:id/licence': write(''),
  };
}

/** ADM-06: the owner of A and B's support access. */
export function supportRoutes({
  clean,
  refused,
  unchanged,
}: RouteChecks): Record<string, RouteEntry> {
  const STATE = `SELECT coalesce(json_agg(g ORDER BY id)::text, '') AS value FROM support_grants g WHERE tenant_id = $1`;
  const grantOfB = async ({ adminUrl, b }: TwoTenants) => {
    const id = randomUUID();
    await withClient(adminUrl, (pg) =>
      pg.query(
        `INSERT INTO support_grants (id, tenant_id, access, granted_by, expires_at)
         VALUES ($1, $2, 'read', $3, now() + interval '1 hour')`,
        [id, b.tenantId, b.owner.userId],
      ),
    );
    return id;
  };
  const own = (method: string, path: string, body?: object): RouteEntry => ({
    access: 'tenant',
    crossTenant: async (env) => {
      await grantOfB(env);
      return unchanged(env, STATE, [env.b.tenantId], async () =>
        clean(await env.ownerA.request(method, path, body), env.b, `${method} ${path}`),
      );
    },
  });
  return {
    'GET /support/grants': own('GET', '/support/grants'),
    'POST /support/grants': own('POST', '/support/grants', { access: 'read', hours: 1 }),
    // No person of a business may call it at all.
    'POST /support/page-views': {
      access: 'tenant',
      crossTenant: async (env) => {
        const answer = await env.ownerA.post('/support/page-views', { page: '/shifts' });
        return refused(answer, env.b, 'POST /support/page-views');
      },
    },
    'POST /support/grants/:id/end': {
      access: 'tenant',
      crossTenant: async (env) => {
        const id = await grantOfB(env);
        return unchanged(env, STATE, [env.b.tenantId], async () =>
          refused(await env.ownerA.post(`/support/grants/${id}/end`), env.b, 'end support'),
        );
      },
    },
  };
}
