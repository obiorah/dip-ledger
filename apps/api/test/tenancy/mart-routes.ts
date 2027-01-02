// PLT-01 cross-tenant suite: the mart's back-office routes (POS-02, POS-06, POS-09, POS-11). Tenant A's owner and
// manager aim at B's station, till and count: they get none of B's data and B's rows stay as they were.
import { randomUUID } from 'node:crypto';
import { withClient } from '@dip-ledger/db/testing';
import type { World } from '../support/world.js';
import type { RouteEntry, TwoTenants } from './routes.js';

type Check = (response: Response, b: World, what: string) => Promise<string[]>;

/** routes.ts's own checks, passed in so this file needs nothing else of it. */
export interface RouteChecks {
  clean: Check;
  refused: Check;
  unchanged: (
    env: TwoTenants,
    query: string,
    params: unknown[],
    act: () => Promise<string[]>,
  ) => Promise<string[]>;
}

/** A till of B's, counted short, waiting for a decision. */
/** One pending till per world: B's cashier may hold only one till that is not closed (till_sessions_one_open). */
const pendingTills = new WeakMap<TwoTenants, Promise<{ tillId: string; closingId: string }>>();

function pendingTillOfB(env: TwoTenants) {
  let till = pendingTills.get(env);
  if (!till) {
    till = insertPendingTillOfB(env);
    pendingTills.set(env, till);
  }
  return till;
}

async function insertPendingTillOfB({ adminUrl, b }: TwoTenants) {
  const [tillId, closingId] = [randomUUID(), randomUUID()];
  await withClient(adminUrl, async (admin) => {
    await admin.query(
      `INSERT INTO till_sessions (id, tenant_id, station_id, cashier_id, opening_float_kobo, status, opened_at,
         trading_day, created_by, device_id)
       VALUES ($1, $2, $3, $4, 500000, 'pending_approval', now(), current_date, $4, $5)`,
      [tillId, b.tenantId, b.stationId, b.attendant.userId, b.device.id],
    );
    await admin.query(
      `INSERT INTO till_closings (id, tenant_id, station_id, till_session_id, attempt, cash_sales_kobo,
         cash_refunds_kobo, petty_cash_kobo, opening_float_kobo, card_kobo, transfer_kobo, expected_cash_kobo,
         declared_cash_kobo, variance_kobo, band, closed_at, created_by, device_id)
       VALUES ($1, $2, $3, $4, 1, 0, 0, 0, 500000, 0, 0, 500000, 300000, -200000, 'manager', now(), $5, $6)`,
      [closingId, b.tenantId, b.stationId, tillId, b.attendant.userId, b.device.id],
    );
  });
  return { tillId, closingId };
}

/** A sale of B's on its pending till, by receipt number: one per world. */
const salesOfB = new WeakMap<TwoTenants, Promise<string>>();

function saleOfB(env: TwoTenants) {
  let sale = salesOfB.get(env);
  if (!sale) {
    sale = insertSaleOfB(env);
    salesOfB.set(env, sale);
  }
  return sale;
}

async function insertSaleOfB(env: TwoTenants) {
  const { tillId } = await pendingTillOfB(env);
  const { adminUrl, b } = env;
  const seq = Math.floor(Math.random() * 1_000_000_000) + 1;
  const receiptNo = `BRC-1-${seq}`;
  await withClient(adminUrl, (admin) =>
    admin.query(
      `INSERT INTO mart_sales (id, tenant_id, station_id, till_session_id, receipt_no, receipt_seq, gross_kobo,
         discount_kobo, total_kobo, vat_kobo, sold_at, trading_day, created_by, device_id)
       VALUES ($1, $2, $3, $4, $5, $6, 35000, 0, 35000, 2442, now(), current_date, $7, $8)`,
      [
        randomUUID(),
        b.tenantId,
        b.stationId,
        tillId,
        receiptNo,
        seq,
        b.attendant.userId,
        b.device.id,
      ],
    ),
  );
  return receiptNo;
}

/** A promotion of B's, running, with a mart item of B's: one per world. */
const promotionsOfB = new WeakMap<TwoTenants, Promise<{ promotionId: string; itemId: string }>>();

function promotionOfB(env: TwoTenants) {
  let promotion = promotionsOfB.get(env);
  if (!promotion) {
    promotion = insertPromotionOfB(env);
    promotionsOfB.set(env, promotion);
  }
  return promotion;
}

async function insertPromotionOfB({ adminUrl, b }: TwoTenants) {
  const [promotionId, itemId] = [randomUUID(), randomUUID()];
  await withClient(adminUrl, async (admin) => {
    await admin.query(
      `INSERT INTO products (id, tenant_id, kind, name, unit, vat_status)
       VALUES ($1, $2, 'mart', $3, 'piece', 'standard')`,
      [itemId, b.tenantId, `B item ${itemId}`],
    );
    await admin.query(
      `INSERT INTO promotions (id, tenant_id, station_id, kind, name, product_id, buy_quantity_milli,
         free_product_id, free_quantity_milli, starts_at, ends_at, created_by)
       VALUES ($1, $2, $3, 'buy_x_get_y', 'B promotion', $4, 2000, $4, 1000, now() - interval '1 hour',
         now() + interval '1 day', $5)`,
      [promotionId, b.tenantId, b.stationId, itemId, b.owner.userId],
    );
  });
  return { promotionId, itemId };
}

const promotionsState = `SELECT md5(coalesce(string_agg(id || ':' || coalesce(cancelled_at::text, ''), '|' ORDER BY id), ''))
  AS value FROM promotions WHERE tenant_id = $1`;

const tillState = `SELECT t.status || (SELECT count(*) FROM till_decisions d WHERE d.till_session_id = t.id) AS value
  FROM till_sessions t WHERE t.id = $1`;
const tillTerminalsState = `SELECT count(*)::text AS value FROM till_terminal_totals WHERE till_session_id = $1`;
const keysState = `SELECT md5(coalesce(string_agg(page || '.' || position || product_id, '|' ORDER BY page, position), ''))
  AS value FROM quick_keys WHERE station_id = $1`;
const settingsState = `SELECT row_to_json(t)::text AS value FROM (
  SELECT till_opening_float_kobo, cashier_discount_limit_bp, cashier_return_limit_kobo, till_variance_tier1_kobo,
    till_variance_tier2_kobo FROM tenants WHERE id = $1) t`;

export function martRoutes({ clean, refused, unchanged }: RouteChecks): Record<string, RouteEntry> {
  /** Each of A's callers gets a refusal that names nothing of B's. */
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
    'GET /mart/quick-keys': {
      access: 'tenant',
      crossTenant: async (env) => [
        ...(await clean(
          await env.ownerA.get(`/mart/quick-keys?stationId=${env.a.stationId}`),
          env.b,
          'GET /mart/quick-keys (own)',
        )),
        ...(await bothRefused(env, 'GET /mart/quick-keys', (caller) =>
          caller.get(`/mart/quick-keys?stationId=${env.b.stationId}`),
        )),
      ],
    },

    'PUT /mart/quick-keys': {
      access: 'tenant',
      crossTenant: (env) =>
        unchanged(env, keysState, [env.b.stationId], () =>
          bothRefused(env, 'PUT /mart/quick-keys', (caller) =>
            caller.request('PUT', '/mart/quick-keys', { stationId: env.b.stationId, keys: [] }),
          ),
        ),
    },

    'GET /mart/settings': {
      access: 'tenant',
      crossTenant: async (env) =>
        clean(await env.managerA.get('/mart/settings'), env.b, 'GET /mart/settings'),
    },

    'PATCH /mart/settings': {
      access: 'tenant',
      crossTenant: (env) =>
        unchanged(env, settingsState, [env.b.tenantId], async () =>
          clean(
            await env.ownerA.patch('/mart/settings', {
              tillOpeningFloatKobo: '700000',
              cashierDiscountLimitBp: 100,
              cashierReturnLimitKobo: '0',
              tillVarianceTier1Kobo: '100000',
              tillVarianceTier2Kobo: '1000000',
            }),
            env.b,
            'PATCH /mart/settings',
          ),
        ),
    },

    'GET /mart/tills': {
      access: 'tenant',
      crossTenant: async (env) => {
        await pendingTillOfB(env);
        const day = new Date().toISOString().slice(0, 10);
        return [
          ...(await clean(
            await env.ownerA.get(`/mart/tills?stationId=${env.a.stationId}&tradingDay=${day}`),
            env.b,
            'GET /mart/tills (own)',
          )),
          ...(await bothRefused(env, 'GET /mart/tills', (caller) =>
            caller.get(`/mart/tills?stationId=${env.b.stationId}&tradingDay=${day}`),
          )),
        ];
      },
    },

    'GET /mart/tills/:tillId': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { tillId } = await pendingTillOfB(env);
        return bothRefused(env, 'GET /mart/tills/:tillId', (caller) =>
          caller.get(`/mart/tills/${tillId}`),
        );
      },
    },

    'GET /mart/receipts': {
      access: 'tenant',
      crossTenant: async (env) => {
        const receiptNo = await saleOfB(env);
        return [
          // B's receipt asked for at B's station, and at A's own: neither finds it.
          ...(await bothRefused(env, 'GET /mart/receipts', (caller) =>
            caller.get(`/mart/receipts?stationId=${env.b.stationId}&receiptNo=${receiptNo}`),
          )),
          ...(await bothRefused(env, 'GET /mart/receipts (own station)', (caller) =>
            caller.get(`/mart/receipts?stationId=${env.a.stationId}&receiptNo=${receiptNo}`),
          )),
        ];
      },
    },

    'GET /mart/promotions': {
      access: 'tenant',
      crossTenant: async (env) => {
        await promotionOfB(env);
        return [
          ...(await clean(
            await env.ownerA.get(`/mart/promotions?stationId=${env.a.stationId}`),
            env.b,
            'GET /mart/promotions (own)',
          )),
          ...(await bothRefused(env, 'GET /mart/promotions', (caller) =>
            caller.get(`/mart/promotions?stationId=${env.b.stationId}`),
          )),
        ];
      },
    },

    'POST /mart/promotions': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { itemId } = await promotionOfB(env);
        const what = 'POST /mart/promotions';
        const offer = (stationId: string) => ({
          stationId,
          kind: 'buy_x_get_y',
          name: 'Not mine',
          productId: itemId,
          buyQuantityMilli: '1000',
          freeProductId: itemId,
          freeQuantityMilli: '1000',
          minFuelKobo: null,
          startsAt: new Date(Date.now() - 60_000).toISOString(),
          endsAt: new Date(Date.now() + 86_400_000).toISOString(),
        });
        return unchanged(env, promotionsState, [env.b.tenantId], async () => [
          // At B's station, and at A's own with B's item.
          ...(await bothRefused(env, `${what} (B's station)`, (caller) =>
            caller.post('/mart/promotions', offer(env.b.stationId)),
          )),
          ...(await refused(
            await env.ownerA.post('/mart/promotions', offer(env.a.stationId)),
            env.b,
            `${what} (B's item)`,
          )),
        ]);
      },
    },

    'POST /mart/promotions/:promotionId/stop': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { promotionId } = await promotionOfB(env);
        const what = 'POST /mart/promotions/:promotionId/stop';
        return unchanged(env, promotionsState, [env.b.tenantId], async () => {
          const failures: string[] = [];
          for (const caller of [env.ownerA, env.managerA]) {
            const response = await caller.post(`/mart/promotions/${promotionId}/stop`, {});
            // A's manager lacks price.set and is refused before the look-up; A's owner finds nothing.
            if (caller === env.ownerA && response.status !== 404)
              failures.push(`${what}: expected 404, got ${response.status}`);
            failures.push(...(await refused(response, env.b, what)));
          }
          return failures;
        });
      },
    },

    'POST /mart/tills/:tillId/terminals': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { tillId } = await pendingTillOfB(env);
        const what = 'POST /mart/tills/:tillId/terminals';
        return unchanged(env, tillTerminalsState, [tillId], async () => {
          const failures: string[] = [];
          for (const caller of [env.ownerA, env.managerA]) {
            const response = await caller.post(`/mart/tills/${tillId}/terminals`, {
              label: 'POS 1',
              totalKobo: '100',
            });
            if (response.status !== 404)
              failures.push(`${what}: expected 404, got ${response.status}`);
            failures.push(...(await refused(response, env.b, what)));
          }
          return failures;
        });
      },
    },

    'POST /mart/tills/:tillId/decision': {
      access: 'tenant',
      crossTenant: async (env) => {
        const { tillId, closingId } = await pendingTillOfB(env);
        const what = 'POST /mart/tills/:tillId/decision';
        return unchanged(env, tillState, [tillId], async () => {
          const failures: string[] = [];
          for (const caller of [env.ownerA, env.managerA]) {
            const response = await caller.post(`/mart/tills/${tillId}/decision`, {
              closingId,
              decision: 'accept',
              comment: 'Not mine',
            });
            if (response.status !== 404)
              failures.push(`${what}: expected 404, got ${response.status}`);
            failures.push(...(await refused(response, env.b, what)));
          }
          return failures;
        });
      },
    },
  };
}
