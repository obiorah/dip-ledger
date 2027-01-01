// PLT-01 cross-tenant checks for billing (BIL-02 to BIL-07). routes.ts spreads them in. Every route works on the
// caller's own subscription; only an invoice has an id that could be another business's. No Paystack key is set here,
// so a payment answers "not set up": test/billing/billing.test.ts pays through the fake.
import { randomUUID } from 'node:crypto';
import { withClient } from '@dip-ledger/db/testing';
import type { RouteChecks } from './mart-routes.js';
import type { RouteEntry, TwoTenants } from './routes.js';

const STATE = `SELECT (SELECT row_to_json(s)::text FROM subscriptions s WHERE tenant_id = $1)
  || (SELECT count(*) FROM billing_bills WHERE tenant_id = $1)
  || (SELECT count(*) FROM billing_authorizations WHERE tenant_id = $1 AND active) AS value`;

/** An invoice of B's. */
async function invoiceOfB({ adminUrl, b }: TwoTenants): Promise<string> {
  const id = randomUUID();
  await withClient(adminUrl, async (admin) => {
    await admin.query(
      `INSERT INTO billing_bills (id, tenant_id, subscription_id, kind, status, paid_at, terms, lines,
         net_kobo, vat_rate_bp, vat_kobo, total_kobo, due_at)
       SELECT $1, $2, id, 'subscribe', 'paid', now(), '{}', '[]', 100, 0, 0, 100, now()
         FROM subscriptions WHERE tenant_id = $2`,
      [id, b.tenantId],
    );
    await admin.query(
      `INSERT INTO billing_invoices (id, tenant_id, number, bill_id, seller, buyer, lines, net_kobo, vat_rate_bp,
         vat_kobo, total_kobo, period_starts_at, period_ends_at, paid_at)
       VALUES ($1, $2, $3, $1, '{"name":"x"}', '{"name":"y"}', '[]', 100, 0, 0, 100, now(), now(), now())`,
      [id, b.tenantId, 800_000_000 + Math.floor(Math.random() * 1_000_000)],
    );
  });
  return id;
}

const NO_ADDON = '00000000-0000-4000-8000-00000000dead';

export function billingRoutes({
  clean,
  refused,
  unchanged,
}: RouteChecks): Record<string, RouteEntry> {
  const own = (method: string, path: string, body?: object): RouteEntry => ({
    access: 'tenant',
    crossTenant: (env) =>
      unchanged(env, STATE, [env.b.tenantId], async () =>
        clean(await env.ownerA.request(method, path, body), env.b, `${method} ${path}`),
      ),
  });
  return {
    'GET /billing': own('GET', '/billing'),
    'POST /billing/plan': {
      access: 'tenant',
      crossTenant: (env) =>
        unchanged(env, STATE, [env.b.tenantId], async () =>
          refused(
            await env.ownerA.post('/billing/plan', { planKey: 'none', interval: 'monthly' }),
            env.b,
            'POST /billing/plan',
          ),
        ),
    },
    'POST /billing/quote': {
      access: 'tenant',
      crossTenant: (env) =>
        unchanged(env, STATE, [env.b.tenantId], async () =>
          refused(
            await env.ownerA.post('/billing/quote', { planKey: 'none', interval: 'monthly' }),
            env.b,
            'POST /billing/quote',
          ),
        ),
    },
    'POST /billing/addons': {
      access: 'tenant',
      crossTenant: (env) =>
        unchanged(env, STATE, [env.b.tenantId], async () =>
          refused(
            await env.ownerA.post('/billing/addons', { addonId: NO_ADDON }),
            env.b,
            'POST /billing/addons',
          ),
        ),
    },
    'POST /billing/addons/quote': {
      access: 'tenant',
      crossTenant: (env) =>
        unchanged(env, STATE, [env.b.tenantId], async () =>
          refused(
            await env.ownerA.post('/billing/addons/quote', { addonId: NO_ADDON }),
            env.b,
            'POST /billing/addons/quote',
          ),
        ),
    },
    'POST /billing/addons/cancel': {
      access: 'tenant',
      crossTenant: (env) =>
        unchanged(env, STATE, [env.b.tenantId], async () =>
          refused(
            await env.ownerA.post('/billing/addons/cancel', { addonId: NO_ADDON, cancelled: true }),
            env.b,
            'POST /billing/addons/cancel',
          ),
        ),
    },
    'POST /billing/pay': {
      access: 'tenant',
      crossTenant: (env) =>
        unchanged(env, STATE, [env.b.tenantId], async () =>
          refused(await env.ownerA.post('/billing/pay', {}), env.b, 'POST /billing/pay'),
        ),
    },
    'POST /billing/returned': own('POST', '/billing/returned', {}),
    'POST /billing/cancel': {
      access: 'tenant',
      crossTenant: (env) =>
        unchanged(env, STATE, [env.b.tenantId], async () =>
          refused(
            await env.ownerA.post('/billing/cancel', { cancelled: true }),
            env.b,
            'POST /billing/cancel',
          ),
        ),
    },
    'DELETE /billing/authorization': own('DELETE', '/billing/authorization'),
    'GET /billing/invoices/:id/pdf': {
      access: 'tenant',
      crossTenant: async (env) =>
        refused(
          await env.ownerA.get(`/billing/invoices/${await invoiceOfB(env)}/pdf`),
          env.b,
          'GET /billing/invoices/:id/pdf',
        ),
    },
    'POST /billing/paystack/webhook': {
      access: 'public',
      reason: 'Paystack calls it; only its signature over the raw body lets anything in (BIL-04).',
    },
  };
}
