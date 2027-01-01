// PLT-01 cross-tenant suite: suppliers, purchase orders, goods received and stock (INV-01 to INV-07, INV-11),
// supplier invoices and payments (INV-12). Tenant A's owner and manager aim
// at B's supplier, station and order: they get none of B's data and B's rows stay as they were.
import { randomUUID } from 'node:crypto';
import { withClient } from '@dip-ledger/db/testing';
import type { RouteChecks } from './mart-routes.js';
import type { RouteEntry, TwoTenants } from './routes.js';

/** A supplier of B's, an item of B's and a draft order to that supplier: one per world. */
const ordersOfB = new WeakMap<
  TwoTenants,
  Promise<{ supplierId: string; itemId: string; orderId: string; receiptId: string }>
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
  const [supplierId, itemId, orderId, receiptId] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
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
    // Goods received at B's station, waiting for approval.
    await admin.query(
      `INSERT INTO goods_receipts (id, tenant_id, station_id, supplier_id, status, received_at,
         trading_day, received_by)
       VALUES ($1, $2, $3, $4, 'pending_approval', now(), current_date, $5)`,
      [receiptId, b.tenantId, b.stationId, supplierId, b.owner.userId],
    );
    await admin.query(
      `INSERT INTO goods_receipt_lines (tenant_id, station_id, receipt_id, line_no, product_id, unit_name,
         factor_milli, quantity_milli, base_quantity_milli, unit_cost_kobo, cost_millikobo)
       VALUES ($1, $2, $3, 1, $4, 'piece', 1000, 12000, 12000, 25000, 25000000)`,
      [b.tenantId, b.stationId, receiptId, itemId],
    );
  });
  return { supplierId, itemId, orderId, receiptId };
}

/** An invoice of B's supplier and a payment against it, over B's waiting receipt (INV-12). */
const moneysOfB = new WeakMap<TwoTenants, Promise<{ invoiceId: string; paymentId: string }>>();

function moneyOfB(env: TwoTenants) {
  let money = moneysOfB.get(env);
  if (!money) {
    money = insertMoneyOfB(env);
    moneysOfB.set(env, money);
  }
  return money;
}

async function insertMoneyOfB(env: TwoTenants) {
  const { supplierId } = await orderOfB(env);
  const [invoiceId, paymentId] = [randomUUID(), randomUUID()];
  await withClient(env.adminUrl, async (admin) => {
    await admin.query(
      `INSERT INTO supplier_invoices (id, tenant_id, supplier_id, invoice_no, invoice_date, due_on,
         amount_kobo, created_by)
       VALUES ($1, $2, $3, 'B-INV-1', current_date, current_date, 300000, $4)`,
      [invoiceId, env.b.tenantId, supplierId, env.b.owner.userId],
    );
    await admin.query(
      `INSERT INTO supplier_payments (id, tenant_id, supplier_id, paid_on, method, amount_kobo, created_by)
       VALUES ($1, $2, $3, current_date, 'bank', 100000, $4)`,
      [paymentId, env.b.tenantId, supplierId, env.b.owner.userId],
    );
    await admin.query(
      `INSERT INTO supplier_payment_allocations (tenant_id, supplier_id, payment_id, invoice_id, amount_kobo)
       VALUES ($1, $2, $3, $4, 100000)`,
      [env.b.tenantId, supplierId, paymentId, invoiceId],
    );
  });
  return { invoiceId, paymentId };
}

/** Two counts at B's station of B's item: one open, one waiting for approval with a figure. */
const countsOfB = new WeakMap<
  TwoTenants,
  Promise<{ openId: string; pendingId: string; itemId: string }>
>();

function countOfB(env: TwoTenants) {
  let counts = countsOfB.get(env);
  if (!counts) {
    counts = insertCountsOfB(env);
    countsOfB.set(env, counts);
  }
  return counts;
}

async function insertCountsOfB(env: TwoTenants) {
  const { itemId } = await orderOfB(env);
  const { adminUrl, b } = env;
  const [openId, pendingId] = [randomUUID(), randomUUID()];
  await withClient(adminUrl, async (admin) => {
    for (const [id, status] of [
      [openId, 'open'],
      [pendingId, 'pending_approval'],
    ] as const) {
      await admin.query(
        `INSERT INTO stock_counts (id, tenant_id, station_id, kind, status, started_at, started_by,
           trading_day, submitted_at, submitted_by)
         VALUES ($1, $2, $3, 'cycle', $4, now() - interval '1 hour', $5, current_date,
           CASE WHEN $4 = 'open' THEN NULL ELSE now() END, CASE WHEN $4 = 'open' THEN NULL ELSE $5::uuid END)`,
        [id, b.tenantId, b.stationId, status, b.owner.userId],
      );
      await admin.query(
        `INSERT INTO stock_count_items (tenant_id, station_id, count_id, product_id, start_on_hand_milli)
         VALUES ($1, $2, $3, $4, 0)`,
        [b.tenantId, b.stationId, id, itemId],
      );
      await admin.query(
        `INSERT INTO stock_count_entries (id, tenant_id, station_id, count_id, product_id, round,
           counted_milli, counted_at, counted_by)
         VALUES ($1, $2, $3, $4, $5, 1, 7000, now() - interval '30 minutes', $6)`,
        [randomUUID(), b.tenantId, b.stationId, id, itemId, b.owner.userId],
      );
    }
  });
  return { openId, pendingId, itemId };
}

const countsState = `SELECT md5(coalesce(string_agg(c.id || c.status || (SELECT count(*) FROM stock_count_entries e
    WHERE e.count_id = c.id), '|' ORDER BY c.id), '')) || (SELECT count(*) FROM stock_ledger l
    WHERE l.tenant_id = $1) AS value FROM stock_counts c WHERE tenant_id = $1`;

/** A write-off of B's waiting for approval: one per world. */
const writeOffsOfB = new WeakMap<TwoTenants, Promise<{ writeOffId: string; itemId: string }>>();

function writeOffOfB(env: TwoTenants) {
  let found = writeOffsOfB.get(env);
  if (!found) {
    found = (async () => {
      const { itemId } = await orderOfB(env);
      const writeOffId = randomUUID();
      await withClient(env.adminUrl, (admin) =>
        admin.query(
          `INSERT INTO stock_write_offs (id, tenant_id, station_id, product_id, quantity_milli, reason,
             status, requested_at, requested_by, trading_day, limit_kobo)
           VALUES ($1, $2, $3, $4, 1000, 'theft', 'pending_approval', now(), $5, current_date, 2000000)`,
          [writeOffId, env.b.tenantId, env.b.stationId, itemId, env.b.owner.userId],
        ),
      );
      return { writeOffId, itemId };
    })();
    writeOffsOfB.set(env, found);
  }
  return found;
}

const writeOffsState = `SELECT md5(coalesce(string_agg(w.id || w.status, '|' ORDER BY w.id), '')) || (SELECT count(*)
    FROM stock_ledger l WHERE l.tenant_id = $1) || (SELECT count(*) FROM stock_adjustment_settings a
    WHERE a.tenant_id = $1) AS value FROM stock_write_offs w WHERE tenant_id = $1`;

/** A transfer of B's on the way from its station to its other station: one per world. */
const transfersOfB = new WeakMap<
  TwoTenants,
  Promise<{ transferId: string; lineId: string; itemId: string }>
>();

function transferOfB(env: TwoTenants) {
  let found = transfersOfB.get(env);
  if (!found) {
    found = (async () => {
      const { itemId } = await orderOfB(env);
      const transferId = randomUUID();
      const lineId = randomUUID();
      await withClient(env.adminUrl, async (admin) => {
        await admin.query(
          `INSERT INTO stock_transfers (id, tenant_id, station_id, to_station_id, status, sent_at, sent_by,
             trading_day)
           VALUES ($1, $2, $3, $4, 'sent', now(), $5, current_date)`,
          [transferId, env.b.tenantId, env.b.stationId, env.b.otherStationId, env.b.owner.userId],
        );
        await admin.query(
          `INSERT INTO stock_transfer_lines (id, tenant_id, station_id, transfer_id, line_no, product_id,
             quantity_milli)
           VALUES ($1, $2, $3, $4, 1, $5, 1000)`,
          [lineId, env.b.tenantId, env.b.stationId, transferId, itemId],
        );
      });
      return { transferId, lineId, itemId };
    })();
    transfersOfB.set(env, found);
  }
  return found;
}

const transfersState = `SELECT md5(coalesce(string_agg(x.id || x.status, '|' ORDER BY x.id), '')) || (SELECT count(*)
    FROM stock_ledger l WHERE l.tenant_id = $1) || (SELECT count(*) FROM stock_transfer_arrivals a
    WHERE a.tenant_id = $1) || (SELECT count(*) FROM stock_transfer_take_backs b
    WHERE b.tenant_id = $1) AS value FROM stock_transfers x WHERE tenant_id = $1`;

const suppliersState = `SELECT md5(coalesce(string_agg(row_to_json(s)::text, '|' ORDER BY id), '')) AS value
  FROM suppliers s WHERE tenant_id = $1`;
const ordersState = `SELECT md5(coalesce(string_agg(o.id || o.status || (SELECT count(*) FROM purchase_order_emails e
    WHERE e.order_id = o.id), '|' ORDER BY o.id), '')) AS value FROM purchase_orders o WHERE tenant_id = $1`;

const receiptsState = `SELECT md5(coalesce(string_agg(r.id || r.status, '|' ORDER BY r.id), '')) || (SELECT count(*)
    FROM stock_ledger l WHERE l.tenant_id = $1) AS value FROM goods_receipts r WHERE tenant_id = $1`;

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

const supplierMoneyState = `SELECT (SELECT count(*) FROM supplier_invoices WHERE tenant_id = $1) || '/' ||
    (SELECT count(*) FROM supplier_invoice_voids WHERE tenant_id = $1) || '/' ||
    (SELECT count(*) FROM supplier_payments WHERE tenant_id = $1) || '/' ||
    (SELECT count(*) FROM supplier_payment_reversals WHERE tenant_id = $1) AS value`;

const alertSettingsState = `SELECT near_expiry_days::text AS value FROM tenants WHERE id = $1`;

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

    'GET /mart/suppliers/:id/prices': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { supplierId } = await orderOfB(env);
        return refused(
          await env.ownerA.get(`/mart/suppliers/${supplierId}/prices`),
          env.b,
          'GET /mart/suppliers/:id/prices',
        );
      },
    },

    'GET /mart/stock': {
      access: 'tenant',
      crossTenant: async (env) => {
        await orderOfB(env);
        return [
          ...(await clean(
            await env.ownerA.get(`/mart/stock?stationId=${env.a.stationId}`),
            env.b,
            'GET /mart/stock (own)',
          )),
          ...(await bothRefused(env, 'GET /mart/stock', (caller) =>
            caller.get(`/mart/stock?stationId=${env.b.stationId}`),
          )),
        ];
      },
    },

    'GET /mart/valuation': {
      access: 'tenant',
      crossTenant: async (env) => {
        await orderOfB(env);
        return [
          ...(await clean(
            await env.ownerA.get(`/mart/valuation?stationId=${env.a.stationId}`),
            env.b,
            'GET /mart/valuation (own)',
          )),
          ...(await bothRefused(env, 'GET /mart/valuation', (caller) =>
            caller.get(`/mart/valuation?stationId=${env.b.stationId}`),
          )),
        ];
      },
    },

    'GET /mart/stock/:productId/movements': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { itemId } = await orderOfB(env);
        return [
          ...(await bothRefused(env, "GET /mart/stock/:productId/movements (B's item)", (caller) =>
            caller.get(`/mart/stock/${itemId}/movements?stationId=${env.a.stationId}`),
          )),
          ...(await bothRefused(
            env,
            "GET /mart/stock/:productId/movements (B's station)",
            (caller) => caller.get(`/mart/stock/${itemId}/movements?stationId=${env.b.stationId}`),
          )),
        ];
      },
    },

    'GET /mart/goods-receipts': {
      access: 'tenant',
      crossTenant: async (env) => {
        await orderOfB(env);
        return [
          ...(await clean(
            await env.ownerA.get(`/mart/goods-receipts?stationId=${env.a.stationId}`),
            env.b,
            'GET /mart/goods-receipts (own)',
          )),
          ...(await bothRefused(env, 'GET /mart/goods-receipts', (caller) =>
            caller.get(`/mart/goods-receipts?stationId=${env.b.stationId}`),
          )),
        ];
      },
    },

    'GET /mart/goods-receipts/recent': {
      access: 'tenant',
      crossTenant: async (env) => {
        await orderOfB(env);
        return [
          ...(await clean(
            await env.ownerA.get(`/mart/goods-receipts/recent?stationId=${env.a.stationId}`),
            env.b,
            'GET /mart/goods-receipts/recent (own)',
          )),
          ...(await bothRefused(env, 'GET /mart/goods-receipts/recent', (caller) =>
            caller.get(`/mart/goods-receipts/recent?stationId=${env.b.stationId}`),
          )),
        ];
      },
    },

    'GET /mart/goods-receipts/to-approve': {
      access: 'tenant',
      crossTenant: async (env) => {
        await orderOfB(env);
        return [
          ...(await clean(
            await env.managerA.get(`/mart/goods-receipts/to-approve?stationId=${env.a.stationId}`),
            env.b,
            'GET /mart/goods-receipts/to-approve (own)',
          )),
          ...(await bothRefused(env, 'GET /mart/goods-receipts/to-approve', (caller) =>
            caller.get(`/mart/goods-receipts/to-approve?stationId=${env.b.stationId}`),
          )),
        ];
      },
    },

    'GET /mart/goods-receipts/:id': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { receiptId } = await orderOfB(env);
        return bothRefused(env, 'GET /mart/goods-receipts/:id', (caller) =>
          caller.get(`/mart/goods-receipts/${receiptId}`),
        );
      },
    },

    'POST /mart/goods-receipts': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { supplierId, itemId, orderId } = await orderOfB(env);
        const body = (stationId: string, order: string | null) => ({
          stationId,
          supplierId,
          orderId: order,
          supplierInvoiceNo: null,
          note: null,
          lines: [
            {
              orderLineId: null,
              productId: itemId,
              unitId: null,
              quantityMilli: '1000',
              unitCostKobo: '100',
              batchNo: null,
              expiresOn: null,
            },
          ],
        });
        return unchanged(env, receiptsState, [env.b.tenantId], async () => [
          ...(await bothRefused(env, 'POST /mart/goods-receipts', (caller) =>
            caller.post('/mart/goods-receipts', body(env.b.stationId, null)),
          )),
          // At A's own station, B's supplier, order and item do not exist.
          ...(await bothRefused(env, 'POST /mart/goods-receipts (own station)', (caller) =>
            caller.post('/mart/goods-receipts', body(env.a.stationId, orderId)),
          )),
        ]);
      },
    },

    'POST /mart/goods-receipts/:id/decide': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { receiptId } = await orderOfB(env);
        return unchanged(env, receiptsState, [env.b.tenantId], () =>
          bothRefused(env, 'POST /mart/goods-receipts/:id/decide', (caller) =>
            caller.post(`/mart/goods-receipts/${receiptId}/decide`, { decision: 'approve' }),
          ),
        );
      },
    },

    'POST /mart/goods-receipts/:id/reverse': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { receiptId } = await orderOfB(env);
        return unchanged(env, receiptsState, [env.b.tenantId], () =>
          bothRefused(env, 'POST /mart/goods-receipts/:id/reverse', (caller) =>
            caller.post(`/mart/goods-receipts/${receiptId}/reverse`, { reason: 'x' }),
          ),
        );
      },
    },

    'GET /mart/stock-counts': {
      access: 'tenant',
      crossTenant: async (env) => {
        await countOfB(env);
        return [
          ...(await clean(
            await env.ownerA.get(`/mart/stock-counts?stationId=${env.a.stationId}`),
            env.b,
            'GET /mart/stock-counts (own)',
          )),
          ...(await bothRefused(env, 'GET /mart/stock-counts', (caller) =>
            caller.get(`/mart/stock-counts?stationId=${env.b.stationId}`),
          )),
        ];
      },
    },

    'GET /mart/stock-counts/categories': {
      access: 'tenant',
      crossTenant: async (env) => {
        const name = `Count category of ${env.b.name}`;
        const id = await withClient(env.adminUrl, async (admin) => {
          const made = await admin.query<{ id: string }>(
            `INSERT INTO product_categories (tenant_id, name) VALUES ($1, $2) RETURNING id`,
            [env.b.tenantId, name],
          );
          return made.rows[0]!.id;
        });
        const response = await env.ownerA.get('/mart/stock-counts/categories');
        const text = await response.clone().text();
        const failures = await clean(response, env.b, 'GET /mart/stock-counts/categories');
        if (text.includes(id) || text.includes(name))
          failures.push("GET /mart/stock-counts/categories: lists B's category");
        return failures;
      },
    },

    'GET /mart/stock-counts/to-approve': {
      access: 'tenant',
      crossTenant: async (env) => {
        await countOfB(env);
        return [
          ...(await clean(
            await env.managerA.get(`/mart/stock-counts/to-approve?stationId=${env.a.stationId}`),
            env.b,
            'GET /mart/stock-counts/to-approve (own)',
          )),
          ...(await bothRefused(env, 'GET /mart/stock-counts/to-approve', (caller) =>
            caller.get(`/mart/stock-counts/to-approve?stationId=${env.b.stationId}`),
          )),
        ];
      },
    },

    'GET /mart/stock-counts/:id': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { openId, pendingId } = await countOfB(env);
        return [
          ...(await bothRefused(env, 'GET /mart/stock-counts/:id', (caller) =>
            caller.get(`/mart/stock-counts/${openId}`),
          )),
          ...(await bothRefused(env, 'GET /mart/stock-counts/:id (waiting)', (caller) =>
            caller.get(`/mart/stock-counts/${pendingId}`),
          )),
        ];
      },
    },

    'GET /mart/stock-counts/:id/review': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { pendingId } = await countOfB(env);
        return bothRefused(env, 'GET /mart/stock-counts/:id/review', (caller) =>
          caller.get(`/mart/stock-counts/${pendingId}/review`),
        );
      },
    },

    'POST /mart/stock-counts': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { itemId } = await countOfB(env);
        return unchanged(env, countsState, [env.b.tenantId], async () => [
          ...(await bothRefused(env, 'POST /mart/stock-counts', (caller) =>
            caller.post('/mart/stock-counts', { stationId: env.b.stationId, kind: 'full' }),
          )),
          // At A's own station, B's item does not exist.
          ...(await bothRefused(env, 'POST /mart/stock-counts (own station)', (caller) =>
            caller.post('/mart/stock-counts', {
              stationId: env.a.stationId,
              kind: 'cycle',
              productIds: [itemId],
            }),
          )),
        ]);
      },
    },

    'POST /mart/stock-counts/:id/entries': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { openId, itemId } = await countOfB(env);
        return unchanged(env, countsState, [env.b.tenantId], () =>
          bothRefused(env, 'POST /mart/stock-counts/:id/entries', (caller) =>
            caller.post(`/mart/stock-counts/${openId}/entries`, {
              entries: [{ id: randomUUID(), productId: itemId, countedMilli: '1000' }],
            }),
          ),
        );
      },
    },

    'POST /mart/stock-counts/:id/submit': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { openId } = await countOfB(env);
        return unchanged(env, countsState, [env.b.tenantId], () =>
          bothRefused(env, 'POST /mart/stock-counts/:id/submit', (caller) =>
            caller.post(`/mart/stock-counts/${openId}/submit`, {}),
          ),
        );
      },
    },

    'POST /mart/stock-counts/:id/decide': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { pendingId } = await countOfB(env);
        return unchanged(env, countsState, [env.b.tenantId], () =>
          bothRefused(env, 'POST /mart/stock-counts/:id/decide', (caller) =>
            caller.post(`/mart/stock-counts/${pendingId}/decide`, { decision: 'approve' }),
          ),
        );
      },
    },

    'POST /mart/stock-counts/:id/cancel': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { openId } = await countOfB(env);
        return unchanged(env, countsState, [env.b.tenantId], () =>
          bothRefused(env, 'POST /mart/stock-counts/:id/cancel', (caller) =>
            caller.post(`/mart/stock-counts/${openId}/cancel`, { reason: 'x' }),
          ),
        );
      },
    },

    'GET /mart/write-offs': {
      access: 'tenant',
      crossTenant: async (env) => {
        await writeOffOfB(env);
        return [
          ...(await clean(
            await env.ownerA.get(`/mart/write-offs?stationId=${env.a.stationId}`),
            env.b,
            'GET /mart/write-offs (own)',
          )),
          ...(await bothRefused(env, 'GET /mart/write-offs', (caller) =>
            caller.get(`/mart/write-offs?stationId=${env.b.stationId}`),
          )),
        ];
      },
    },

    'GET /mart/write-offs/to-approve': {
      access: 'tenant',
      crossTenant: async (env) => {
        await writeOffOfB(env);
        return [
          ...(await clean(
            await env.managerA.get(`/mart/write-offs/to-approve?stationId=${env.a.stationId}`),
            env.b,
            'GET /mart/write-offs/to-approve (own)',
          )),
          ...(await bothRefused(env, 'GET /mart/write-offs/to-approve', (caller) =>
            caller.get(`/mart/write-offs/to-approve?stationId=${env.b.stationId}`),
          )),
        ];
      },
    },

    'GET /mart/write-offs/:id': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { writeOffId } = await writeOffOfB(env);
        return bothRefused(env, 'GET /mart/write-offs/:id', (caller) =>
          caller.get(`/mart/write-offs/${writeOffId}`),
        );
      },
    },

    'GET /mart/write-offs/:id/review': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { writeOffId } = await writeOffOfB(env);
        return bothRefused(env, 'GET /mart/write-offs/:id/review', (caller) =>
          caller.get(`/mart/write-offs/${writeOffId}/review`),
        );
      },
    },

    'POST /mart/write-offs': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { itemId } = await writeOffOfB(env);
        const body = (stationId: string) => ({
          id: randomUUID(),
          stationId,
          productId: itemId,
          quantityMilli: '1000',
          reason: 'damaged',
          note: '',
        });
        return unchanged(env, writeOffsState, [env.b.tenantId], async () => [
          ...(await bothRefused(env, 'POST /mart/write-offs', (caller) =>
            caller.post('/mart/write-offs', body(env.b.stationId)),
          )),
          // At A's own station, B's item does not exist.
          ...(await bothRefused(env, 'POST /mart/write-offs (own station)', (caller) =>
            caller.post('/mart/write-offs', body(env.a.stationId)),
          )),
        ]);
      },
    },

    'POST /mart/write-offs/:id/decide': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { writeOffId } = await writeOffOfB(env);
        return unchanged(env, writeOffsState, [env.b.tenantId], () =>
          bothRefused(env, 'POST /mart/write-offs/:id/decide', (caller) =>
            caller.post(`/mart/write-offs/${writeOffId}/decide`, { decision: 'approve' }),
          ),
        );
      },
    },

    'GET /mart/transfers': {
      access: 'tenant',
      crossTenant: async (env) => {
        await transferOfB(env);
        return [
          ...(await clean(
            await env.ownerA.get(`/mart/transfers?stationId=${env.a.stationId}`),
            env.b,
            'GET /mart/transfers (own)',
          )),
          ...(await bothRefused(env, 'GET /mart/transfers', (caller) =>
            caller.get(`/mart/transfers?stationId=${env.b.otherStationId}`),
          )),
        ];
      },
    },

    'GET /mart/transfers/destinations': {
      access: 'tenant',
      crossTenant: async (env) => [
        ...(await clean(
          await env.ownerA.get(`/mart/transfers/destinations?stationId=${env.a.stationId}`),
          env.b,
          'GET /mart/transfers/destinations (own)',
        )),
        ...(await bothRefused(env, 'GET /mart/transfers/destinations', (caller) =>
          caller.get(`/mart/transfers/destinations?stationId=${env.b.stationId}`),
        )),
      ],
    },

    'GET /mart/transfers/:id': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { transferId } = await transferOfB(env);
        return bothRefused(env, 'GET /mart/transfers/:id', (caller) =>
          caller.get(`/mart/transfers/${transferId}`),
        );
      },
    },

    'POST /mart/transfers': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { itemId } = await transferOfB(env);
        const body = (stationId: string, toStationId: string) => ({
          id: randomUUID(),
          stationId,
          toStationId,
          note: '',
          lines: [{ productId: itemId, quantityMilli: '1000' }],
        });
        return unchanged(env, transfersState, [env.b.tenantId], async () => [
          ...(await bothRefused(env, 'POST /mart/transfers', (caller) =>
            caller.post('/mart/transfers', body(env.b.stationId, env.b.otherStationId)),
          )),
          // From A's own station to B's: B's station and item do not exist for A.
          ...(await bothRefused(env, 'POST /mart/transfers (own station)', (caller) =>
            caller.post('/mart/transfers', body(env.a.stationId, env.b.stationId)),
          )),
        ]);
      },
    },

    'POST /mart/transfers/:id/arrival': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { transferId, lineId } = await transferOfB(env);
        return unchanged(env, transfersState, [env.b.tenantId], () =>
          bothRefused(env, 'POST /mart/transfers/:id/arrival', (caller) =>
            caller.post(`/mart/transfers/${transferId}/arrival`, {
              id: randomUUID(),
              note: '',
              lines: [{ lineId, receivedMilli: '1000' }],
            }),
          ),
        );
      },
    },

    'POST /mart/transfers/:id/take-back': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { transferId } = await transferOfB(env);
        return unchanged(env, transfersState, [env.b.tenantId], () =>
          bothRefused(env, 'POST /mart/transfers/:id/take-back', (caller) =>
            caller.post(`/mart/transfers/${transferId}/take-back`, { reason: 'Not yours' }),
          ),
        );
      },
    },

    'GET /mart/adjustment-limit': {
      access: 'tenant',
      crossTenant: async (env) => [
        ...(await clean(
          await env.ownerA.get(`/mart/adjustment-limit?stationId=${env.a.stationId}`),
          env.b,
          'GET /mart/adjustment-limit (own)',
        )),
        ...(await bothRefused(env, 'GET /mart/adjustment-limit', (caller) =>
          caller.get(`/mart/adjustment-limit?stationId=${env.b.stationId}`),
        )),
      ],
    },

    'PUT /mart/adjustment-limit': {
      access: 'tenant',
      crossTenant: async (env) =>
        unchanged(env, writeOffsState, [env.b.tenantId], () =>
          bothRefused(env, 'PUT /mart/adjustment-limit', (caller) =>
            caller.request('PUT', '/mart/adjustment-limit', {
              stationId: env.b.stationId,
              limitKobo: '1',
            }),
          ),
        ),
    },

    'GET /mart/reorder': {
      access: 'tenant',
      crossTenant: async (env) => [
        ...(await clean(
          await env.ownerA.get(`/mart/reorder?stationId=${env.a.stationId}`),
          env.b,
          'GET /mart/reorder (own)',
        )),
        ...(await bothRefused(env, 'GET /mart/reorder', (caller) =>
          caller.get(`/mart/reorder?stationId=${env.b.stationId}`),
        )),
      ],
    },

    'GET /mart/near-expiry': {
      access: 'tenant',
      crossTenant: async (env) => [
        ...(await clean(
          await env.ownerA.get(`/mart/near-expiry?stationId=${env.a.stationId}`),
          env.b,
          'GET /mart/near-expiry (own)',
        )),
        ...(await bothRefused(env, 'GET /mart/near-expiry', (caller) =>
          caller.get(`/mart/near-expiry?stationId=${env.b.stationId}`),
        )),
      ],
    },

    'GET /mart/stock-alert-settings': {
      access: 'tenant',
      crossTenant: async (env) =>
        clean(
          await env.managerA.get('/mart/stock-alert-settings'),
          env.b,
          'GET /mart/stock-alert-settings',
        ),
    },

    'PATCH /mart/stock-alert-settings': {
      access: 'tenant',
      crossTenant: (env) =>
        unchanged(env, alertSettingsState, [env.b.tenantId], async () =>
          clean(
            await env.ownerA.patch('/mart/stock-alert-settings', { nearExpiryDays: 45 }),
            env.b,
            'PATCH /mart/stock-alert-settings',
          ),
        ),
    },
    'GET /mart/supplier-balances': {
      access: 'tenant',
      crossTenant: async (env) => {
        await moneyOfB(env);
        return clean(
          await env.ownerA.get('/mart/supplier-balances'),
          env.b,
          'GET /mart/supplier-balances',
        );
      },
    },

    'GET /mart/suppliers/:id/statement': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { supplierId } = await orderOfB(env);
        await moneyOfB(env);
        return refused(
          await env.ownerA.get(`/mart/suppliers/${supplierId}/statement`),
          env.b,
          'GET /mart/suppliers/:id/statement',
        );
      },
    },

    'GET /mart/suppliers/:id/receipts-to-invoice': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { supplierId } = await orderOfB(env);
        return refused(
          await env.ownerA.get(`/mart/suppliers/${supplierId}/receipts-to-invoice`),
          env.b,
          'GET /mart/suppliers/:id/receipts-to-invoice',
        );
      },
    },

    'POST /mart/suppliers/:id/invoices': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { supplierId, receiptId } = await orderOfB(env);
        return unchanged(env, supplierMoneyState, [env.b.tenantId], async () =>
          refused(
            await env.ownerA.post(`/mart/suppliers/${supplierId}/invoices`, {
              id: randomUUID(),
              invoiceNo: 'A-TAKE',
              invoiceDate: '2026-12-19',
              receiptIds: [receiptId],
              note: null,
            }),
            env.b,
            'POST /mart/suppliers/:id/invoices',
          ),
        );
      },
    },

    'POST /mart/suppliers/:id/payments': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { supplierId } = await orderOfB(env);
        const { invoiceId } = await moneyOfB(env);
        return unchanged(env, supplierMoneyState, [env.b.tenantId], async () =>
          refused(
            await env.ownerA.post(`/mart/suppliers/${supplierId}/payments`, {
              id: randomUUID(),
              paidOn: '2026-12-19',
              method: 'bank',
              reference: null,
              note: null,
              allocations: [{ invoiceId, amountKobo: '1000' }],
            }),
            env.b,
            'POST /mart/suppliers/:id/payments',
          ),
        );
      },
    },

    'POST /mart/supplier-invoices/:id/void': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { invoiceId } = await moneyOfB(env);
        return unchanged(env, supplierMoneyState, [env.b.tenantId], async () =>
          refused(
            await env.ownerA.post(`/mart/supplier-invoices/${invoiceId}/void`, { reason: 'Taken' }),
            env.b,
            'POST /mart/supplier-invoices/:id/void',
          ),
        );
      },
    },

    'POST /mart/supplier-payments/:id/reverse': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { paymentId } = await moneyOfB(env);
        return unchanged(env, supplierMoneyState, [env.b.tenantId], async () =>
          refused(
            await env.ownerA.post(`/mart/supplier-payments/${paymentId}/reverse`, {
              reason: 'Taken',
            }),
            env.b,
            'POST /mart/supplier-payments/:id/reverse',
          ),
        );
      },
    },
  };
}
