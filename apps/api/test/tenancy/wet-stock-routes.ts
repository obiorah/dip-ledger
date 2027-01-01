// PLT-01 cross-tenant checks for the wet-stock web routes (WET-03 to WET-13). routes.ts spreads them in.
import { randomUUID } from 'node:crypto';
import { withClient } from '@dip-ledger/db/testing';
import { leaks } from '../support/world.js';
import type { RouteEntry, TwoTenants } from './routes.js';

/** A delivery of B's with an open claim, straight into B's rows. */
async function deliveryOfB({ adminUrl, b }: TwoTenants) {
  const [deliveryId, claimId] = [randomUUID(), randomUUID()];
  const waybillNo = `WB-B-${deliveryId.slice(0, 8)}`;
  await withClient(adminUrl, async (admin) => {
    const product = await admin.query<{ id: string }>(
      `SELECT id FROM products WHERE tenant_id = $1 AND preset_key = 'PMS'`,
      [b.tenantId],
    );
    await admin.query(
      `INSERT INTO deliveries (id, tenant_id, station_id, product_id, depot, supplier, waybill_no, truck_no,
         driver_name, waybill_milli, received_milli, short_milli, discharge_started_at, discharge_ended_at,
         trading_day, created_by, device_id)
       VALUES ($1, $2, $3, $4, 'Apapa', 'B supplier', $5, 'LAG-1', 'B driver', 10000000, 9900000, 100000,
         now() - interval '1 hour', now(), current_date, $6, $7)`,
      [
        deliveryId,
        b.tenantId,
        b.stationId,
        product.rows[0]!.id,
        waybillNo,
        b.manager.userId,
        b.device.id,
      ],
    );
    await admin.query(
      `INSERT INTO delivery_claims (id, tenant_id, station_id, delivery_id, short_milli, note, opened_at, created_by)
       VALUES ($1, $2, $3, $4, 100000, 'B claim', now(), $5)`,
      [claimId, b.tenantId, b.stationId, deliveryId, b.manager.userId],
    );
  });
  return { deliveryId, claimId, waybillNo };
}

/** How many costs and claim decisions B's delivery has: an attempt by A must change neither. */
async function stateOf({ adminUrl }: TwoTenants, deliveryId: string, claimId: string) {
  return withClient(adminUrl, async (admin) => {
    const { rows } = await admin.query<{ value: string }>(
      `SELECT (SELECT count(*) FROM delivery_costs WHERE delivery_id = $1)::text || '/' ||
              (SELECT count(*) FROM delivery_claim_events WHERE claim_id = $2)::text AS value`,
      [deliveryId, claimId],
    );
    return rows[0]!.value;
  });
}

/** A's caller finds none of B's delivery; the reply names nothing of B; B's rows are unchanged. */
function refusesDelivery(
  what: string,
  act: (env: TwoTenants, ids: { deliveryId: string; claimId: string }) => Promise<Response>[],
): RouteEntry {
  return {
    access: 'tenant',
    crossTenant: async (env) => {
      const ids = await deliveryOfB(env);
      const before = await stateOf(env, ids.deliveryId, ids.claimId);
      const failures: string[] = [];
      for (const pending of act(env, ids)) {
        const response = await pending;
        const text = await response.text();
        if (response.status !== 404 && response.status !== 403)
          failures.push(
            `${what}: expected 404 or 403, got ${response.status} ${text.slice(0, 200)}`,
          );
        failures.push(...leaks(text, env.b).map((leak) => `${what}: ${leak}`));
        if (text.includes(ids.deliveryId) || text.includes(ids.waybillNo))
          failures.push(`${what}: names B's delivery`);
      }
      const after = await stateOf(env, ids.deliveryId, ids.claimId);
      if (before !== after) failures.push(`${what}: B's delivery changed: ${before} -> ${after}`);
      return failures;
    },
  };
}

/** A tank of B's at its first station, with its own tolerance, straight into B's rows. */
async function tankOfB({ adminUrl, b }: TwoTenants) {
  const tankId = randomUUID();
  const tankName = `B tank ${tankId.slice(0, 8)}`;
  const productId = await withClient(adminUrl, async (admin) => {
    const product = await admin.query<{ id: string }>(
      `SELECT id FROM products WHERE tenant_id = $1 AND preset_key = 'PMS'`,
      [b.tenantId],
    );
    await admin.query(
      `INSERT INTO tanks (id, tenant_id, station_id, product_id, name, capacity_milli)
       VALUES ($1, $2, $3, $4, $5, 33000000)`,
      [tankId, b.tenantId, b.stationId, product.rows[0]!.id, tankName],
    );
    await admin.query(
      `INSERT INTO wetstock_tolerances (id, tenant_id, station_id, tank_id, product_id, tolerance_bp, set_by)
       VALUES ($1, $2, $3, $4, $5, 777, $6)`,
      [randomUUID(), b.tenantId, b.stationId, tankId, product.rows[0]!.id, b.owner.userId],
    );
    return product.rows[0]!.id;
  });
  return { tankId, tankName, productId };
}

/** How many tolerances B has set: an attempt by A must not add one. */
async function tolerancesOfB({ adminUrl, b }: TwoTenants) {
  return withClient(adminUrl, async (admin) => {
    const { rows } = await admin.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM wetstock_tolerances WHERE tenant_id = $1`,
      [b.tenantId],
    );
    return rows[0]!.n;
  });
}

export const WET_STOCK_ROUTES: Record<string, RouteEntry> = {
  // WET-03, WET-06: A asks for B's station by id, and for its own: neither shows B's delivery.
  'GET /deliveries': {
    access: 'tenant',
    crossTenant: async (env) => {
      const ids = await deliveryOfB(env);
      const today = new Date().toISOString().slice(0, 10);
      const failures: string[] = [];
      for (const caller of [env.ownerA, env.managerA]) {
        const what = 'GET /deliveries';
        const theirs = await caller.get(
          `/deliveries?stationId=${env.b.stationId}&from=${today}&to=${today}`,
        );
        const text = await theirs.text();
        if (theirs.status !== 404 && theirs.status !== 403)
          failures.push(`${what} of B's station: expected 404 or 403, got ${theirs.status}`);
        failures.push(...leaks(text, env.b).map((leak) => `${what}: ${leak}`));
        const own = await caller.get(
          `/deliveries?stationId=${env.a.stationId}&from=${today}&to=${today}`,
        );
        const ownText = await own.text();
        if (own.status !== 200) failures.push(`${what} of A's station: got ${own.status}`);
        failures.push(...leaks(ownText, env.b).map((leak) => `${what}: ${leak}`));
        if (ownText.includes(ids.deliveryId) || ownText.includes(ids.waybillNo))
          failures.push(`${what}: names B's delivery`);
      }
      return failures;
    },
  },
  // WET-06, WET-11: A's owner adds no cost to B's delivery.
  'POST /deliveries/:deliveryId/costs': refusesDelivery(
    'POST /deliveries/:deliveryId/costs',
    (env, { deliveryId }) => [
      env.ownerA.post(`/deliveries/${deliveryId}/costs`, {
        productCostPerUnitKobo: '80000',
        freightKobo: '0',
        otherCostsKobo: '0',
      }),
    ],
  ),
  // WET-13: A asks where a transfer from B's station can go, and from its own: neither names B's tanks.
  'GET /transfers/targets': {
    access: 'tenant',
    crossTenant: async (env) => {
      const tankId = randomUUID();
      const tankName = `B far tank ${tankId.slice(0, 8)}`;
      await withClient(env.adminUrl, async (admin) => {
        const product = await admin.query<{ id: string }>(
          `SELECT id FROM products WHERE tenant_id = $1 AND preset_key = 'PMS'`,
          [env.b.tenantId],
        );
        await admin.query(
          `INSERT INTO tanks (id, tenant_id, station_id, product_id, name, capacity_milli)
           VALUES ($1, $2, $3, $4, $5, 33000000)`,
          [tankId, env.b.tenantId, env.b.otherStationId, product.rows[0]!.id, tankName],
        );
      });
      const failures: string[] = [];
      for (const caller of [env.ownerA, env.managerA]) {
        const what = 'GET /transfers/targets';
        const theirs = await caller.get(`/transfers/targets?stationId=${env.b.stationId}`);
        const text = await theirs.text();
        if (theirs.status !== 404)
          failures.push(`${what} of B's station: expected 404, got ${theirs.status}`);
        const own = await caller.get(`/transfers/targets?stationId=${env.a.stationId}`);
        const ownText = await own.text();
        if (own.status !== 200) failures.push(`${what} of A's station: got ${own.status}`);
        for (const reply of [text, ownText]) {
          failures.push(...leaks(reply, env.b).map((leak) => `${what}: ${leak}`));
          if (reply.includes(tankId) || reply.includes(tankName))
            failures.push(`${what}: names B's tank`);
        }
      }
      return failures;
    },
  },
  // WET-04: A's owner settles no claim of B's.
  'POST /deliveries/claims/:claimId/decision': refusesDelivery(
    'POST /deliveries/claims/:claimId/decision',
    (env, { claimId }) => [
      env.ownerA.post(`/deliveries/claims/${claimId}/decision`, {
        status: 'written_off',
        note: 'Not mine',
      }),
    ],
  ),
  // WET-07, WET-08: A asks for the day of B's station, and of its own: neither names B's tank.
  'GET /wet-stock/reconciliation': {
    access: 'tenant',
    crossTenant: async (env) => {
      const { tankId, tankName } = await tankOfB(env);
      const today = new Date().toISOString().slice(0, 10);
      const failures: string[] = [];
      for (const caller of [env.ownerA, env.managerA]) {
        const what = 'GET /wet-stock/reconciliation';
        const theirs = await caller.get(
          `/wet-stock/reconciliation?stationId=${env.b.stationId}&tradingDay=${today}`,
        );
        const text = await theirs.text();
        if (theirs.status !== 404)
          failures.push(`${what} of B's station: expected 404, got ${theirs.status}`);
        const own = await caller.get(
          `/wet-stock/reconciliation?stationId=${env.a.stationId}&tradingDay=${today}`,
        );
        const ownText = await own.text();
        if (own.status !== 200) failures.push(`${what} of A's station: got ${own.status}`);
        for (const reply of [text, ownText]) {
          failures.push(...leaks(reply, env.b).map((leak) => `${what}: ${leak}`));
          if (reply.includes(tankId) || reply.includes(tankName))
            failures.push(`${what}: names B's tank`);
        }
      }
      return failures;
    },
  },
  // WET-07: Home asks for every station at once, and for one: B's is no station of A's.
  'GET /wet-stock/today': {
    access: 'tenant',
    crossTenant: async (env) => {
      const { tankId, tankName } = await tankOfB(env);
      const today = new Date().toISOString().slice(0, 10);
      const what = 'GET /wet-stock/today';
      const failures: string[] = [];
      for (const caller of [env.ownerA, env.managerA]) {
        const path = `/wet-stock/today?tradingDay=${today}`;
        const theirs = await caller.get(`${path}&stationId=${env.b.stationId}`);
        if (theirs.status !== 404)
          failures.push(`${what} of B's station: expected 404, got ${theirs.status}`);
        const own = await caller.get(path);
        if (own.status !== 200) failures.push(`${what}: got ${own.status}`);
        for (const reply of [await theirs.text(), await own.text()]) {
          failures.push(...leaks(reply, env.b).map((leak) => `${what}: ${leak}`));
          if (reply.includes(tankId) || reply.includes(tankName))
            failures.push(`${what}: names B's tank`);
        }
      }
      return failures;
    },
  },
  // WET-12: A asks for the trend of B's station, and of its own: neither names B's tank.
  'GET /wet-stock/trend': {
    access: 'tenant',
    crossTenant: async (env) => {
      const { tankId, tankName } = await tankOfB(env);
      const today = new Date().toISOString().slice(0, 10);
      const failures: string[] = [];
      for (const caller of [env.ownerA, env.managerA]) {
        const what = 'GET /wet-stock/trend';
        const theirs = await caller.get(
          `/wet-stock/trend?stationId=${env.b.stationId}&to=${today}`,
        );
        const text = await theirs.text();
        if (theirs.status !== 404)
          failures.push(`${what} of B's station: expected 404, got ${theirs.status}`);
        const own = await caller.get(`/wet-stock/trend?stationId=${env.a.stationId}&to=${today}`);
        const ownText = await own.text();
        if (own.status !== 200) failures.push(`${what} of A's station: got ${own.status}`);
        for (const reply of [text, ownText]) {
          failures.push(...leaks(reply, env.b).map((leak) => `${what}: ${leak}`));
          if (reply.includes(tankId) || reply.includes(tankName))
            failures.push(`${what}: names B's tank`);
        }
      }
      return failures;
    },
  },
  // WET-09: A's owner lists only A's fuels and tanks.
  'GET /wet-stock/tolerances': {
    access: 'tenant',
    crossTenant: async (env) => {
      const { tankId, tankName, productId } = await tankOfB(env);
      const what = 'GET /wet-stock/tolerances';
      const own = await env.ownerA.get('/wet-stock/tolerances');
      const text = await own.text();
      const failures: string[] = [];
      if (own.status !== 200) failures.push(`${what}: got ${own.status}`);
      failures.push(...leaks(text, env.b).map((leak) => `${what}: ${leak}`));
      if (text.includes(tankId) || text.includes(tankName) || text.includes(productId))
        failures.push(`${what}: names B's tank or fuel`);
      return failures;
    },
  },
  // WET-09: A's owner sets no tolerance on B's fuel or tank.
  'POST /wet-stock/tolerances': {
    access: 'tenant',
    crossTenant: async (env) => {
      const { tankId, productId } = await tankOfB(env);
      const before = await tolerancesOfB(env);
      const what = 'POST /wet-stock/tolerances';
      const failures: string[] = [];
      for (const body of [
        { productId, toleranceBp: 900 },
        { productId, tankId, toleranceBp: 900 },
      ]) {
        const response = await env.ownerA.post('/wet-stock/tolerances', body);
        const text = await response.text();
        if (response.status !== 404)
          failures.push(`${what}: expected 404, got ${response.status} ${text.slice(0, 200)}`);
        failures.push(...leaks(text, env.b).map((leak) => `${what}: ${leak}`));
      }
      const after = await tolerancesOfB(env);
      if (before !== after) failures.push(`${what}: B's tolerances changed: ${before} -> ${after}`);
      return failures;
    },
  },
};
