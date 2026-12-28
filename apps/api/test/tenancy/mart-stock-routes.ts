// PLT-01 cross-tenant suite: suppliers and purchase orders (INV-02, INV-11). Tenant A's owner and manager aim
// at B's supplier, station and order: they get none of B's data and B's rows stay as they were.
import { randomUUID } from 'node:crypto';
import { withClient } from '@dip-ledger/db/testing';
import type { RouteChecks } from './mart-routes.js';
import type { RouteEntry, TwoTenants } from './routes.js';

/** A supplier of B's, an item of B's and a draft order to that supplier: one per world. */
const ordersOfB = new WeakMap<
  TwoTenants,
  Promise<{ supplierId: string; itemId: string; orderId: string }>
>();

function orderOfB(env: TwoTenants) {
  let order = ordersOfB.get(env);
  if (!order) {
    order = insertOrderOfB(env);
    ordersOfB.set(env, order);
  }
  return order;
}

async function insertOrderOfB({ adminUrl, b }: TwoTenants) {
  const [supplierId, itemId, orderId] = [randomUUID(), randomUUID(), randomUUID()];
  await withClient(adminUrl, async (admin) => {
    await admin.query(
      `INSERT INTO suppliers (id, tenant_id, name, bank_account_number, created_by)
       VALUES ($1, $2, $3, '1012345678', $4)`,
      [supplierId, b.tenantId, `B supplier ${supplierId}`, b.owner.userId],
    );
    await admin.query(
      `INSERT INTO products (id, tenant_id, kind, name, unit, vat_status)
       VALUES ($1, $2, 'mart', $3, 'piece', 'standard')`,
      [itemId, b.tenantId, `B item ${itemId}`],
    );
    await admin.query(
      `INSERT INTO purchase_orders (id, tenant_id, station_id, supplier_id, order_no, created_by)
       VALUES ($1, $2, $3, $4, 1, $5)`,
      [orderId, b.tenantId, b.stationId, supplierId, b.owner.userId],
    );
    await admin.query(
      `INSERT INTO purchase_order_lines (tenant_id, station_id, order_id, line_no, product_id, unit_name,
         factor_milli, quantity_milli, unit_cost_kobo)
       VALUES ($1, $2, $3, 1, $4, 'piece', 1000, 12000, 25000)`,
      [b.tenantId, b.stationId, orderId, itemId],
    );
  });
  return { supplierId, itemId, orderId };
}

const suppliersState = `SELECT md5(coalesce(string_agg(row_to_json(s)::text, '|' ORDER BY id), '')) AS value
  FROM suppliers s WHERE tenant_id = $1`;
const ordersState = `SELECT md5(coalesce(string_agg(o.id || o.status || (SELECT count(*) FROM purchase_order_emails e
    WHERE e.order_id = o.id), '|' ORDER BY o.id), '')) AS value FROM purchase_orders o WHERE tenant_id = $1`;

const supplierBody = (name: string) => ({
  name,
  contactName: null,
  phone: null,
  email: null,
  address: null,
  paymentTermsDays: 0,
  bankName: null,
  bankAccountNumber: null,
  bankAccountName: null,
});

export function martStockRoutes({
  clean,
  refused,
  unchanged,
}: RouteChecks): Record<string, RouteEntry> {
  const bothRefused = async (
    env: TwoTenants,
    what: string,
    act: (caller: TwoTenants['ownerA']) => Promise<Response>,
  ) => {
    const failures: string[] = [];
    for (const caller of [env.ownerA, env.managerA])
      failures.push(...(await refused(await act(caller), env.b, what)));
    return failures;
  };
  return {
    'GET /mart/suppliers': {
      access: 'tenant',
      crossTenant: async (env) => {
        await orderOfB(env);
        return [
          ...(await clean(
            await env.ownerA.get('/mart/suppliers?archived=true'),
            env.b,
            'GET /mart/suppliers',
          )),
          ...(await clean(
            await env.managerA.get('/mart/suppliers'),
            env.b,
            'GET /mart/suppliers (manager)',
          )),
        ];
      },
    },

    'POST /mart/suppliers': {
      access: 'tenant',
      crossTenant: async (env) => {
        await orderOfB(env);
        return unchanged(env, suppliersState, [env.b.tenantId], async () => {
          const response = await env.ownerA.post(
            '/mart/suppliers',
            supplierBody(`A ${randomUUID()}`),
          );
          if (response.status !== 201) return [`POST /mart/suppliers: ${response.status}`];
          return clean(response, env.b, 'POST /mart/suppliers');
        });
      },
    },

    'PUT /mart/suppliers/:id': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { supplierId } = await orderOfB(env);
        return unchanged(env, suppliersState, [env.b.tenantId], async () =>
          refused(
            await env.ownerA.request('PUT', `/mart/suppliers/${supplierId}`, supplierBody('Taken')),
            env.b,
            'PUT /mart/suppliers/:id',
          ),
        );
      },
    },

    'POST /mart/suppliers/:id/archive': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { supplierId } = await orderOfB(env);
        return unchanged(env, suppliersState, [env.b.tenantId], async () =>
          refused(
            await env.ownerA.post(`/mart/suppliers/${supplierId}/archive`, { archived: true }),
            env.b,
            'POST /mart/suppliers/:id/archive',
          ),
        );
      },
    },

    'GET /mart/stock-items': {
      access: 'tenant',
      crossTenant: async (env) => {
        await orderOfB(env);
        return [
          ...(await clean(
            await env.managerA.get(`/mart/stock-items?stationId=${env.a.stationId}`),
            env.b,
            'GET /mart/stock-items (own)',
          )),
          ...(await bothRefused(env, 'GET /mart/stock-items', (caller) =>
            caller.get(`/mart/stock-items?stationId=${env.b.stationId}`),
          )),
        ];
      },
    },

    'GET /mart/purchase-orders': {
      access: 'tenant',
      crossTenant: async (env) => {
        await orderOfB(env);
        return [
          ...(await clean(
            await env.ownerA.get(`/mart/purchase-orders?stationId=${env.a.stationId}`),
            env.b,
            'GET /mart/purchase-orders (own)',
          )),
          ...(await bothRefused(env, 'GET /mart/purchase-orders', (caller) =>
            caller.get(`/mart/purchase-orders?stationId=${env.b.stationId}`),
          )),
        ];
      },
    },

    'POST /mart/purchase-orders': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { supplierId, itemId } = await orderOfB(env);
        const body = (stationId: string) => ({
          stationId,
          supplierId,
          expectedOn: null,
          note: null,
          lines: [{ productId: itemId, unitId: null, quantityMilli: '1000', unitCostKobo: '100' }],
        });
        return unchanged(env, ordersState, [env.b.tenantId], async () => [
          ...(await bothRefused(env, 'POST /mart/purchase-orders', (caller) =>
            caller.post('/mart/purchase-orders', body(env.b.stationId)),
          )),
          // At A's own station, B's supplier and item do not exist.
          ...(await bothRefused(env, 'POST /mart/purchase-orders (own station)', (caller) =>
            caller.post('/mart/purchase-orders', body(env.a.stationId)),
          )),
        ]);
      },
    },

    'GET /mart/purchase-orders/:id': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { orderId } = await orderOfB(env);
        return bothRefused(env, 'GET /mart/purchase-orders/:id', (caller) =>
          caller.get(`/mart/purchase-orders/${orderId}`),
        );
      },
    },

    'GET /mart/purchase-orders/:id/pdf': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { orderId } = await orderOfB(env);
        return bothRefused(env, 'GET /mart/purchase-orders/:id/pdf', (caller) =>
          caller.get(`/mart/purchase-orders/${orderId}/pdf`),
        );
      },
    },

    'POST /mart/purchase-orders/:id/send': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { orderId } = await orderOfB(env);
        return unchanged(env, ordersState, [env.b.tenantId], () =>
          bothRefused(env, 'POST /mart/purchase-orders/:id/send', (caller) =>
            caller.post(`/mart/purchase-orders/${orderId}/send`, { email: 'x@example.com' }),
          ),
        );
      },
    },

    'POST /mart/purchase-orders/:id/cancel': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { orderId } = await orderOfB(env);
        return unchanged(env, ordersState, [env.b.tenantId], () =>
          bothRefused(env, 'POST /mart/purchase-orders/:id/cancel', (caller) =>
            caller.post(`/mart/purchase-orders/${orderId}/cancel`, { reason: 'x' }),
          ),
        );
      },
    },
  };
}
