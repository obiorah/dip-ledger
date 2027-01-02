// PLT-01 cross-tenant suite: every API route, classified. routes.test.ts fails if the app serves a
// route that is missing here, so a new endpoint can't ship without a decision on its tenant scope.
//
// Each tenant check acts as tenant A (its owner, who holds every permission in A, or A's device) and
// aims at tenant B's ids. It passes when A gets none of B's data and B's rows are unchanged.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { hashPin } from '@dip-ledger/db';
import { STARTER_CATEGORIES } from '@dip-ledger/domain';
import { withClient } from '@dip-ledger/db/testing';
import { client, deviceSignIn, leaks, type ApiClient, type World } from '../support/world.js';
import { createForecourt } from './fixtures.js';
import { WET_STOCK_ROUTES } from './wet-stock-routes.js';
import { DOCUMENT_ROUTES } from './documents-routes.js';
import { BANK_ROUTES } from './banking-routes.js';
import { EXPENSE_ROUTES } from './expenses-routes.js';
import { billingRoutes } from './billing-routes.js';
import { licenceRoutes, supportRoutes, PLATFORM_ROUTES } from './platform-routes.js';
import { martRoutes } from './mart-routes.js';
import { martStockRoutes } from './mart-stock-routes.js';
import { reportRoutes } from './reports-routes.js';

export interface TwoTenants {
  app: INestApplication;
  baseUrl: string;
  adminUrl: string;
  a: World;
  b: World;
  /** A's owner, signed in on the web with A active. */
  ownerA: ApiClient;
  /** A's station manager, signed in on the web: holds price.station.end, pump.service.set and so on. */
  managerA: ApiClient;
  /** A's attendant, signed in by PIN on A's device. */
  deviceA: ApiClient;
}

export type RouteEntry =
  /** Serves no tenant data at all. Say why. */
  | { access: 'public'; reason: string }
  /** The platform console's (ADR 0031): `refusals` lists who got in that should not. */
  | { access: 'admin'; refusals: (env: TwoTenants) => Promise<string[]> }
  /**
   * Serves or changes tenant data. `crossTenant` must show that tenant A's caller gets none of
   * tenant B's data through this route; it returns the failures it finds.
   */
  | { access: 'tenant'; crossTenant: (env: TwoTenants) => Promise<string[]> };

/** Fails unless the response is a refusal (4xx) and names nothing of B. */
async function refused(response: Response, b: World, what: string): Promise<string[]> {
  const text = await response.text();
  const failures = leaks(text, b);
  if (response.status < 400 || response.status >= 500) {
    failures.push(`${what}: expected a 4xx refusal, got ${response.status} ${text.slice(0, 200)}`);
  }
  return failures;
}

/**
 * Fails unless the response succeeds (2xx) and names nothing of B. A refusal must not count as a
 * pass: a check that only saw a 403 proved nothing about what the route serves.
 */
async function clean(response: Response, b: World, what: string): Promise<string[]> {
  const text = await response.text();
  const failures = leaks(text, b);
  if (response.status < 200 || response.status >= 300) {
    failures.push(`${what}: expected success, got ${response.status} ${text.slice(0, 200)}`);
  }
  return failures;
}

/** Fails if the response names anything of B or is a server error; a 2xx or a 4xx are both fine. */
async function noLeak(response: Response, b: World, what: string): Promise<string[]> {
  const text = await response.text();
  const failures = leaks(text, b);
  if (response.status >= 500)
    failures.push(`${what}: server error ${response.status} ${text.slice(0, 200)}`);
  return failures;
}

async function scalar(env: TwoTenants, query: string, params: unknown[]): Promise<string> {
  return withClient(env.adminUrl, async (admin) => {
    const result = await admin.query<{ value: unknown }>(query, params);
    return JSON.stringify(result.rows[0]?.value ?? null);
  });
}

/** Runs `act`, then fails if `query` (run as superuser on B's rows) gives a different answer. */
async function unchanged(
  env: TwoTenants,
  query: string,
  params: unknown[],
  act: () => Promise<string[]>,
): Promise<string[]> {
  const before = await scalar(env, query, params);
  const failures = await act();
  const after = await scalar(env, query, params);
  if (before !== after) failures.push(`B's data changed: ${before} -> ${after}`);
  return failures;
}

/** A change of B's, held for B's manager. */
async function holdForB(env: TwoTenants): Promise<{ id: string; opId: string }> {
  const opId = `cross-tenant-held-${randomUUID()}`;
  return withClient(env.adminUrl, async (admin) => {
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO sync_uploads (tenant_id, device_id, op_id, op, table_name, record_id, payload,
         client_created_at, created_by, status, code, reason)
       VALUES ($1, $2, $3, 'PUT', 'probe', $3, '{}', now(), $4, 'held', 'CREATOR_CHANGED', 'x')
       RETURNING id`,
      [env.b.tenantId, env.b.device.id, opId, env.b.attendant.userId],
    );
    return { id: rows[0]!.id, opId };
  });
}

/** A change of B's the server refused (DEV-09), for "Needs attention". */
async function refuseForB(env: TwoTenants): Promise<string> {
  const opId = `cross-tenant-refused-${randomUUID()}`;
  return withClient(env.adminUrl, async (admin) => {
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO sync_uploads (tenant_id, device_id, op_id, op, table_name, record_id, payload,
         client_created_at, created_by, status, code, reason)
       VALUES ($1, $2, $3, 'PUT', 'probe', $3, '{}', now(), $4, 'rejected', 'PERMISSION_DENIED', 'x')
       RETURNING id`,
      [env.b.tenantId, env.b.device.id, opId, env.b.attendant.userId],
    );
    return rows[0]!.id;
  });
}

/** A void that B's manager approved with their PIN. */
async function pinApprovalOfB({ adminUrl, b }: TwoTenants): Promise<string> {
  return withClient(adminUrl, async (admin) => {
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO pin_approvals (tenant_id, station_id, device_id, kind, table_name, record_id, amount_kobo,
         about, approver_id, asked_by, approved_at)
       VALUES ($1, $2, $3, 'shop_void', 'mart_sale_voids', $4, 100, 'Receipt X', $5, $6, now()) RETURNING id`,
      [b.tenantId, b.stationId, b.device.id, randomUUID(), b.manager.userId, b.attendant.userId],
    );
    return rows[0]!.id;
  });
}

/** DEV-09: neither holder of sync.attention.decide in A finds B's held change, and it stays held. */
async function decideHeldOfB(env: TwoTenants, decision: 'approve' | 'refuse'): Promise<string[]> {
  const { id } = await holdForB(env);
  const what = `POST /sync/attention/:id/${decision}`;
  return unchanged(
    env,
    'SELECT status AS value FROM sync_uploads WHERE id = $1',
    [id],
    async () => {
      const failures: string[] = [];
      for (const caller of [env.ownerA, env.managerA]) {
        const response = await caller.post(`/sync/attention/${id}/${decision}`, {
          reason: 'Not mine',
        });
        if (response.status !== 404) failures.push(`${what}: expected 404, got ${response.status}`);
        failures.push(...(await refused(response, env.b, what)));
      }
      return failures;
    },
  );
}

/** A notification of B's owner, unread (NOT-01). */
async function notificationOfB({ adminUrl, b }: TwoTenants): Promise<string> {
  const id = randomUUID();
  await withClient(adminUrl, (admin) =>
    admin.query(
      `INSERT INTO notifications (id, tenant_id, user_id, type, station_id, entity_type, entity_id, params, in_app, dedupe_key)
       VALUES ($1, $2, $3, 'long_shift', $4, 'shift', $1, $5, true, $6)`,
      [
        id,
        b.tenantId,
        b.owner.userId,
        b.stationId,
        JSON.stringify({ person: b.attendant.name }),
        `cross-tenant:${id}`,
      ],
    ),
  );
  return id;
}

/** A shift of B's whose cash variance waits for a decision (SHF-11). Gives its declaration. */
async function pendingShiftOfB({ adminUrl, b }: TwoTenants): Promise<string> {
  const [shiftId, declarationId] = [randomUUID(), randomUUID()];
  await withClient(adminUrl, async (admin) => {
    await admin.query(
      `INSERT INTO shifts (id, tenant_id, station_id, attendant_id, mode, status, opened_at, trading_day, created_by)
       VALUES ($1, $2, $3, $4, 'totals', 'pending_approval', now(), current_date, $4)`,
      [shiftId, b.tenantId, b.stationId, b.attendant.userId],
    );
    await admin.query(
      `INSERT INTO shift_closings (id, tenant_id, station_id, shift_id, version, closed_at, expected_sales_kobo, created_by)
       VALUES ($1, $2, $3, $4, 1, now(), 500000, $5)`,
      [declarationId, b.tenantId, b.stationId, shiftId, b.attendant.userId],
    );
    await admin.query(
      `INSERT INTO shift_declarations (id, tenant_id, station_id, shift_id, closing_id, attempt, card_kobo, transfer_kobo,
         expected_sales_kobo, expected_cash_kobo, declared_cash_kobo, variance_kobo, band, declared_at, created_by)
       VALUES ($1, $2, $3, $4, $1, 1, 0, 0, 500000, 500000, 0, -500000, 'manager', now(), $5)`,
      [declarationId, b.tenantId, b.stationId, shiftId, b.attendant.userId],
    );
  });
  return declarationId;
}

/** EXP1-02: an expense of B's above the limit, waiting for a decision. */
async function pendingExpenseOfB({ adminUrl, b }: TwoTenants): Promise<string> {
  const id = randomUUID();
  await withClient(adminUrl, (admin) =>
    admin.query(
      `INSERT INTO expenses (id, tenant_id, station_id, category_id, amount_kobo, payee, source, spent_on,
         made_at, trading_day, limit_kobo, created_by)
       SELECT $1, $2, $3, c.id, 9000000, 'Payee B', 'bank_transfer', current_date, now(), current_date,
         2000000, $4
       FROM expense_categories c WHERE c.tenant_id = $2 ORDER BY c.id LIMIT 1`,
      [id, b.tenantId, b.stationId, b.manager.userId],
    ),
  );
  return id;
}

/**
 * SHF-17: A's owner finds no shift of B's to reopen or correct. A's manager may not reopen; since
 * BR-SHF-12 (ADR 0007, item 10) a manager with shift.close may correct, so finds no shift of B's either.
 */
async function notTheirShift(env: TwoTenants, action: 'reopen' | 'corrections', body: object) {
  const declarationId = await pendingShiftOfB(env);
  const what = `POST /shifts/:shiftId/${action}`;
  const state = `SELECT s.id::text || s.status || (SELECT count(*) FROM shift_closings c WHERE c.shift_id = s.id)
      || (SELECT count(*) FROM shift_reopenings r WHERE r.shift_id = s.id) AS value
    FROM shift_declarations d JOIN shifts s ON s.id = d.shift_id WHERE d.id = $1`;
  return unchanged(env, state, [declarationId], async () => {
    const shiftId = await withClient(
      env.adminUrl,
      async (admin) =>
        (
          await admin.query<{ id: string }>(
            'SELECT shift_id AS id FROM shift_declarations WHERE id = $1',
            [declarationId],
          )
        ).rows[0]!.id,
    );
    const failures: string[] = [];
    for (const [caller, expected] of [
      [env.ownerA, 404],
      [env.managerA, action === 'reopen' ? 403 : 404],
    ] as const) {
      const response = await caller.post(`/shifts/${shiftId}/${action}`, body);
      if (response.status !== expected)
        failures.push(`${what}: expected ${expected}, got ${response.status}`);
      failures.push(...(await refused(response, env.b, what)));
    }
    return failures;
  });
}

const membershipState = `SELECT row_to_json(m)::text AS value FROM (
  SELECT m.deactivated_at, (SELECT json_agg(r ORDER BY r.id) FROM role_assignments r WHERE r.membership_id = m.id) AS roles,
         (SELECT row_to_json(p) FROM staff_pins p WHERE p.membership_id = m.id) AS pin,
         (SELECT json_agg(l ORDER BY l.device_id) FROM pin_lockouts l WHERE l.membership_id = m.id) AS lockouts
  FROM memberships m WHERE m.id = $1) m`;

type Forecourt = Awaited<ReturnType<typeof createForecourt>> & {
  categoryId: string;
  fieldId: string;
  scheduledPriceId: string;
};
const forecourts = new WeakMap<TwoTenants, Promise<{ a: Forecourt; b: Forecourt }>>();

/** Each tenant's tank, pump, nozzle, item, category, custom field and station price, made once. */
function setupOf(env: TwoTenants) {
  const make = (world: World) =>
    withClient(env.adminUrl, async (admin) => {
      const forecourt = await createForecourt(admin, world.tenantId, world.stationId);
      const named = async (table: string) => {
        const result = await admin.query<{ id: string }>(
          `INSERT INTO ${table} (tenant_id, name) VALUES ($1, $2) RETURNING id`,
          [world.tenantId, `Ref of ${world.name}`],
        );
        return result.rows[0]!.id;
      };
      for (const [stationId, kobo] of [
        [null, 90_000],
        [world.stationId, 95_000],
      ])
        await admin.query(
          `INSERT INTO prices (tenant_id, product_id, station_id, price_kobo, effective_at, set_by)
           VALUES ($1, $2, $3, $4, now() - interval '1 day', $5)`,
          [world.tenantId, forecourt.fuelProductId, stationId, kobo, world.owner.userId],
        );
      const scheduled = await admin.query<{ id: string }>(
        `INSERT INTO prices (tenant_id, product_id, station_id, price_kobo, effective_at, set_by)
         VALUES ($1, $2, $3, 99000, now() + interval '1 day', $4) RETURNING id`,
        [world.tenantId, forecourt.fuelProductId, world.stationId, world.owner.userId],
      );
      return {
        ...forecourt,
        scheduledPriceId: scheduled.rows[0]!.id,
        categoryId: await named('product_categories'),
        fieldId: await named('product_custom_fields'),
      };
    });
  let made = forecourts.get(env);
  if (!made) {
    made = Promise.all([make(env.a), make(env.b)]).then(([a, b]) => ({ a, b }));
    forecourts.set(env, made);
  }
  return made;
}

/** Everything B has set up, so any change to it shows. */
const setupState = `SELECT md5(coalesce(string_agg(x, '|' ORDER BY x), '')) AS value FROM (
  ${[
    'stations',
    'tanks',
    'tank_calibration_rows',
    'pumps',
    'pump_service_events',
    'nozzles',
    'meter_resets',
    'products',
    'product_categories',
    'product_custom_fields',
    'product_units',
    'product_variants',
    'barcodes',
    'product_reorder_levels',
    'prices',
  ]
    .map((table) => `SELECT row_to_json(t)::text AS x FROM ${table} t WHERE tenant_id = $1`)
    .join(' UNION ALL ')}) rows`;

type Aim = { what: string; response: Response };
/** A's owner aims at B's setup: every attempt is refused and nothing of B changes. */
function refusesSetup(
  aims: (env: TwoTenants, a: Forecourt, b: Forecourt) => Promise<Aim[]>,
): RouteEntry {
  return {
    access: 'tenant',
    crossTenant: async (env) => {
      const { a, b } = await setupOf(env);
      return unchanged(env, setupState, [env.b.tenantId], async () => {
        const failures: string[] = [];
        for (const { what, response } of await aims(env, a, b)) {
          const text = await response.clone().text();
          failures.push(...(await refused(response, env.b, what)));
          if (text.includes(b.tankId) || text.includes(b.itemId))
            failures.push(`${what}: names B's setup`);
        }
        return failures;
      });
    },
  };
}
/** A's owner reads or adds in A: it works, names nothing of B and changes nothing of B. */
function servesOwnSetup(act: (env: TwoTenants, a: Forecourt) => Promise<Response>): RouteEntry {
  return {
    access: 'tenant',
    crossTenant: async (env) => {
      const { a, b } = await setupOf(env);
      return unchanged(env, setupState, [env.b.tenantId], async () => {
        const response = await act(env, a);
        const text = await response.clone().text();
        const failures = await clean(response, env.b, 'own setup');
        for (const id of Object.values(b))
          if (text.includes(id)) failures.push(`response contains B's ${id}`);
        return failures;
      });
    },
  };
}

const newStation = {
  name: 'Added',
  code: 'ADDED',
  address: '1 Road',
  state: 'Lagos',
  lga: 'Ikeja',
};
const csvFile = (text: string) => new TextEncoder().encode(text);

/** Keyed by `METHOD /path`, with Nest's path syntax (`/stations/:id`). */
export const ROUTES: Record<string, RouteEntry> = {
  'GET /': { access: 'public', reason: 'Greeting for uptime checks; reads no data.' },

  'GET /legal/:document': {
    access: 'public',
    reason: 'NFR-08: sends a phone to the privacy notice and the terms on the web; reads no data.',
  },
  'GET /sign-up': {
    access: 'public',
    reason: 'ADM-05: the length of the trial, which the sign-up page promises to everybody.',
  },
  'POST /sign-up': {
    access: 'public',
    reason: 'ONB-01: before any account or business exists; answers only an id and a time.',
  },
  'POST /sign-up/resend': {
    access: 'public',
    reason: 'ONB-01: sends the waiting sign-up another code; answers only its id and a time.',
  },
  'POST /sign-up/verify': {
    access: 'public',
    reason: 'ONB-02: makes a new business for the proven address; answers only its id.',
  },

  'ALL /auth/*path': {
    access: 'tenant',
    // PLT-08: Better Auth's organization routes only list and activate the caller's own businesses.
    crossTenant: async (env) => [
      ...(await clean(await env.ownerA.get('/auth/organization/list'), env.b, 'organization/list')),
      ...(await refused(
        await env.ownerA.post('/auth/organization/set-active', { organizationId: env.b.tenantId }),
        env.b,
        'set-active to B',
      )),
      // Better Auth clears the active tenant when a non-member asks for another one (fail safe), so
      // select A again; the later checks need it.
      ...(await clean(
        await env.ownerA.post('/auth/organization/set-active', { organizationId: env.a.tenantId }),
        env.b,
        'set-active back to A',
      )),
      ...(await clean(await env.ownerA.get('/auth/get-session'), env.b, 'get-session')),
    ],
  },

  'GET /me': {
    access: 'tenant',
    crossTenant: async (env) => clean(await env.ownerA.get('/me'), env.b, 'GET /me'),
  },

  // ADM-08: Dip Ledger's own words, the same for every business on a plan.
  'GET /announcements': {
    access: 'tenant',
    crossTenant: async (env) =>
      clean(await env.ownerA.get('/announcements'), env.b, 'GET /announcements'),
  },
  'GET /entitlements': {
    access: 'tenant',
    crossTenant: async (env) =>
      clean(await env.ownerA.get('/entitlements'), env.b, 'GET /entitlements'),
  },

  // A person's own numbers belong to no business; the answer and the change are the caller's alone.
  ...Object.fromEntries(
    (
      [
        ['GET', '/me/contact', undefined],
        ['PUT', '/me/contact', { phone: '0803 123 4567', whatsapp: null }],
        ['POST', '/me/contact/put-away', undefined],
      ] as const
    ).map(([method, path, body]) => [
      `${method} ${path}`,
      {
        access: 'tenant',
        crossTenant: (env: TwoTenants) =>
          unchanged(
            env,
            'SELECT row_to_json(u)::text AS value FROM users u WHERE id = $1',
            [env.b.owner.userId],
            async () => clean(await env.ownerA.request(method, path, body), env.b, path),
          ),
      } satisfies RouteEntry,
    ]),
  ),
  'PUT /staff/:membershipId/contact': {
    access: 'tenant',
    crossTenant: (env) =>
      unchanged(
        env,
        'SELECT phone AS value FROM users WHERE id = $1',
        [env.b.manager.userId],
        async () =>
          refused(
            await env.ownerA.request('PUT', `/staff/${env.b.manager.membershipId}/contact`, {
              phone: '0803 123 4567',
              whatsapp: null,
            }),
            env.b,
            "correct B's manager's number",
          ),
      ),
  },

  'GET /staff': {
    access: 'tenant',
    crossTenant: async (env) => clean(await env.ownerA.get('/staff'), env.b, 'GET /staff'),
  },

  'POST /staff/invitations': {
    access: 'tenant',
    // A's owner names B's station in an invitation: refused, and B gets no invitation.
    crossTenant: (env) =>
      unchanged(
        env,
        'SELECT count(*) AS value FROM invitations WHERE tenant_id = $1',
        [env.b.tenantId],
        async () =>
          refused(
            await env.ownerA.post('/staff/invitations', {
              name: 'Cross tenant',
              roles: [{ role: 'pump_attendant', stationId: env.b.stationId }],
            }),
            env.b,
            'invite to B station',
          ),
      ),
  },

  'GET /staff/invitations': {
    access: 'tenant',
    crossTenant: async (env) =>
      clean(await env.ownerA.get('/staff/invitations'), env.b, 'GET /staff/invitations'),
  },

  'POST /staff/invitations/:id/revoke': {
    access: 'tenant',
    crossTenant: (env) =>
      unchanged(
        env,
        'SELECT status AS value FROM invitations WHERE id = $1',
        [env.b.invitation.id],
        async () =>
          refused(
            await env.ownerA.post(`/staff/invitations/${env.b.invitation.id}/revoke`),
            env.b,
            "revoke B's invitation",
          ),
      ),
  },

  'POST /staff/:membershipId/deactivate': {
    access: 'tenant',
    crossTenant: (env) =>
      unchanged(env, membershipState, [env.b.attendant.membershipId], async () =>
        refused(
          await env.ownerA.post(`/staff/${env.b.attendant.membershipId}/deactivate`),
          env.b,
          "deactivate B's attendant",
        ),
      ),
  },

  'POST /staff/:membershipId/reactivate': {
    access: 'tenant',
    crossTenant: async (env) => {
      // B's attendant deactivated first, so a leak would show as them coming back.
      await withClient(env.adminUrl, (admin) =>
        admin.query('UPDATE memberships SET deactivated_at = now() WHERE id = $1', [
          env.b.attendant.membershipId,
        ]),
      );
      try {
        return await unchanged(env, membershipState, [env.b.attendant.membershipId], async () =>
          refused(
            await env.ownerA.post(`/staff/${env.b.attendant.membershipId}/reactivate`),
            env.b,
            "reactivate B's attendant",
          ),
        );
      } finally {
        await withClient(env.adminUrl, (admin) =>
          admin.query('UPDATE memberships SET deactivated_at = NULL WHERE id = $1', [
            env.b.attendant.membershipId,
          ]),
        );
      }
    },
  },

  'POST /staff/:membershipId/roles': {
    access: 'tenant',
    crossTenant: (env) =>
      unchanged(env, membershipState, [env.b.attendant.membershipId], async () => [
        ...(await refused(
          await env.ownerA.post(`/staff/${env.b.attendant.membershipId}/roles`, {
            role: 'owner',
            stationId: null,
          }),
          env.b,
          "give B's attendant a role",
        )),
        // A's own member, at B's station.
        ...(await refused(
          await env.ownerA.post(`/staff/${env.a.attendant.membershipId}/roles`, {
            role: 'pump_attendant',
            stationId: env.b.otherStationId,
          }),
          env.b,
          "give A's attendant a role at B's station",
        )),
      ]),
  },

  'POST /staff/:membershipId/roles/:assignmentId/revoke': {
    access: 'tenant',
    crossTenant: (env) =>
      unchanged(env, membershipState, [env.b.manager.membershipId], async () => [
        ...(await refused(
          await env.ownerA.post(
            `/staff/${env.b.manager.membershipId}/roles/${env.b.manager.assignmentIds[0]}/revoke`,
          ),
          env.b,
          "revoke B's manager's role",
        )),
        ...(await refused(
          await env.ownerA.post(
            `/staff/${env.a.manager.membershipId}/roles/${env.b.manager.assignmentIds[0]}/revoke`,
          ),
          env.b,
          "revoke B's assignment through A's membership",
        )),
      ]),
  },

  'POST /staff/:membershipId/pin/reset': {
    access: 'tenant',
    crossTenant: (env) =>
      unchanged(env, membershipState, [env.b.attendant.membershipId], async () =>
        refused(
          await env.ownerA.post(`/staff/${env.b.attendant.membershipId}/pin/reset`, {
            temporaryPin: '9182',
          }),
          env.b,
          "reset B's attendant's PIN",
        ),
      ),
  },

  'POST /staff/:membershipId/pin/unlock': {
    access: 'tenant',
    crossTenant: async (env) => {
      // Lock B's attendant on B's device first, so an unlock that crossed tenants would show.
      await withClient(env.adminUrl, (admin) =>
        admin.query(
          `INSERT INTO pin_lockouts (tenant_id, membership_id, device_id, failed_count, locked_at)
           VALUES ($1, $2, $3, 5, now()) ON CONFLICT DO NOTHING`,
          [env.b.tenantId, env.b.attendant.membershipId, env.b.device.id],
        ),
      );
      return unchanged(env, membershipState, [env.b.attendant.membershipId], async () => [
        ...(await refused(
          await env.ownerA.post(`/staff/${env.b.attendant.membershipId}/pin/unlock`, {
            deviceId: env.b.device.id,
          }),
          env.b,
          "unlock B's attendant",
        )),
        ...(await refused(
          await env.ownerA.post(`/staff/${env.a.attendant.membershipId}/pin/unlock`, {
            deviceId: env.b.device.id,
          }),
          env.b,
          "unlock on B's device",
        )),
      ]);
    },
  },

  'POST /invitations/accept': {
    access: 'tenant',
    // Public, but the token is B's: presenting it against A's tenant id must not find it.
    crossTenant: (env) =>
      unchanged(
        env,
        'SELECT status AS value FROM invitations WHERE id = $1',
        [env.b.invitation.tokenInvitationId],
        async () =>
          refused(
            await client(env.baseUrl).post('/invitations/accept', {
              tenantId: env.a.tenantId,
              token: env.b.invitation.token,
              password: 'long-enough-password',
            }),
            env.b,
            "accept B's invitation under A",
          ),
      ),
  },

  'POST /invitations/redeem-code': {
    access: 'tenant',
    // B's code on A's device: not found, and B's invitation stays pending.
    crossTenant: (env) =>
      unchanged(
        env,
        'SELECT status AS value FROM invitations WHERE id = $1',
        [env.b.invitation.id],
        async () =>
          refused(
            await client(env.baseUrl).request(
              'POST',
              '/invitations/redeem-code',
              { code: env.b.invitation.code, pin: '4826' },
              { 'x-device-credential': env.a.device.credential },
            ),
            env.b,
            "redeem B's code on A's device",
          ),
      ),
  },

  'POST /device/sign-in': {
    access: 'tenant',
    crossTenant: async (env) => [
      // B's staff number and PIN on A's device sign in as nobody of B.
      ...(await (async () => {
        const response = await deviceSignIn(env.baseUrl, env.a, env.b.attendant);
        const text = await response.text();
        const failures = leaks(text, env.b);
        if (response.status === 200 && !text.includes(env.a.attendant.name)) {
          failures.push(`sign-in on A's device returned someone not of A: ${text.slice(0, 200)}`);
        }
        return failures;
      })()),
      // A forged credential pairing A's tenant with B's device.
      ...(await refused(
        await client(env.baseUrl).request(
          'POST',
          '/device/sign-in',
          { staffNumber: env.b.attendant.staffNumber, pin: env.b.attendant.pin },
          { 'x-device-credential': `${env.a.tenantId}.${env.b.device.id}.${env.b.device.secret}` },
        ),
        env.b,
        "B's device under A's tenant",
      )),
    ],
  },

  'POST /device/change-pin': {
    access: 'tenant',
    // A device session changes only its own PIN. Every world seeds the same PIN, so first give B's
    // attendant one that A's attendant doesn't share; then B's PIN must fail as A's current PIN, and
    // B's PIN row must be untouched.
    crossTenant: async (env) => {
      const bPin = '9024';
      await withClient(env.adminUrl, async (admin) =>
        admin.query('UPDATE staff_pins SET pin_hash = $1 WHERE membership_id = $2', [
          await hashPin(bPin),
          env.b.attendant.membershipId,
        ]),
      );
      return unchanged(env, membershipState, [env.b.attendant.membershipId], async () =>
        refused(
          await env.deviceA.post('/device/change-pin', { currentPin: bPin, newPin: '8642' }),
          env.b,
          "change PIN using B's PIN as the current PIN",
        ),
      );
    },
  },

  'POST /device/register': {
    access: 'tenant',
    // Public: the code alone picks the tenant. A code made in A registers a device in A only, and a
    // code that names nobody is refused without saying anything about B.
    crossTenant: async (env) => {
      const made = await env.ownerA.post('/devices/registration-codes', {
        stationId: env.a.stationId,
        name: 'Cross tenant till',
      });
      const failures: string[] = [];
      if (made.status !== 201) failures.push(`could not make A's code: ${made.status}`);
      const { code } = (await made.json()) as { code: string };
      const response = await client(env.baseUrl).post('/device/register', { code });
      const text = await response.text();
      failures.push(...leaks(text, env.b));
      if (response.status !== 201 || !text.includes(env.a.tenantId)) {
        failures.push(`A's code did not register into A: ${response.status} ${text.slice(0, 200)}`);
      }
      failures.push(
        ...(await refused(
          await client(env.baseUrl).post('/device/register', { code: 'ZZZZ2222' }),
          env.b,
          'made-up code',
        )),
      );
      return failures;
    },
  },

  'GET /devices': {
    access: 'tenant',
    crossTenant: async (env) => clean(await env.ownerA.get('/devices'), env.b, 'GET /devices'),
  },

  'POST /devices/registration-codes': {
    access: 'tenant',
    // A's owner names B's station: refused, and B gets no registration code.
    crossTenant: (env) =>
      unchanged(
        env,
        'SELECT count(*) AS value FROM device_registrations WHERE tenant_id = $1',
        [env.b.tenantId],
        async () =>
          refused(
            await env.ownerA.post('/devices/registration-codes', {
              stationId: env.b.stationId,
              name: 'Cross tenant till',
            }),
            env.b,
            "code for B's station",
          ),
      ),
  },

  'POST /devices/:id/revoke': {
    access: 'tenant',
    crossTenant: (env) =>
      unchanged(
        env,
        'SELECT row_to_json(d)::text AS value FROM devices d WHERE id = $1',
        [env.b.device.id],
        async () =>
          refused(
            await env.ownerA.post(`/devices/${env.b.device.id}/revoke`),
            env.b,
            "revoke B's device",
          ),
      ),
  },

  'GET /audit-log': {
    access: 'tenant',
    crossTenant: async (env) => [
      ...(await clean(await env.ownerA.get('/audit-log'), env.b, 'GET /audit-log')),
      ...(await noLeak(
        await env.ownerA.get(`/audit-log?stationId=${env.b.stationId}`),
        env.b,
        'audit by B station',
      )),
      ...(await clean(await env.ownerA.get('/audit-log?format=csv'), env.b, 'audit CSV')),
      // PLT-13: an older page, from a cursor past every entry, still reads A's entries only.
      ...(await clean(
        await env.ownerA.get('/audit-log?before=2999-01-01T00:00:00.000000Z~9223372036854775807'),
        env.b,
        'audit older page',
      )),
    ],
  },

  'GET /stations': {
    access: 'tenant',
    crossTenant: async (env) => {
      const response = await env.ownerA.get('/stations');
      const text = await response.text();
      const failures = leaks(text, env.b);
      if (response.status !== 200 || !text.includes(env.a.stationId)) {
        failures.push(`A's stations not listed: ${response.status} ${text.slice(0, 200)}`);
      }
      return failures;
    },
  },

  'GET /setup/progress': {
    access: 'tenant',
    crossTenant: async (env) =>
      clean(await env.ownerA.get('/setup/progress'), env.b, 'GET /setup/progress'),
  },

  'POST /setup/dismiss': {
    access: 'tenant',
    crossTenant: (env) =>
      unchanged(
        env,
        'SELECT count(*) AS value FROM setup_dismissals WHERE tenant_id = $1',
        [env.b.tenantId],
        async () =>
          clean(
            await env.ownerA.post('/setup/dismiss', { step: 'catalogue', dismissed: true }),
            env.b,
            'POST /setup/dismiss',
          ),
      ),
  },

  // ONB-05: only ever the caller's own sample; B's is not seen, not made and not removed by A.
  'GET /sample': {
    access: 'tenant',
    crossTenant: async (env) => clean(await env.ownerA.get('/sample'), env.b, 'GET /sample'),
  },

  'POST /sample': {
    access: 'tenant',
    crossTenant: (env) =>
      unchanged(
        env,
        'SELECT count(*) AS value FROM sample_tenants WHERE real_tenant_id = $1 OR owner_user_id = $2',
        [env.b.tenantId, env.b.owner.userId],
        async () => clean(await env.ownerA.post('/sample'), env.b, 'POST /sample'),
      ),
  },

  'POST /sample/removal': {
    access: 'tenant',
    crossTenant: (env) =>
      unchanged(
        env,
        'SELECT count(*) AS value FROM sample_removals WHERE owner_user_id = $1',
        [env.b.owner.userId],
        async () => clean(await env.ownerA.post('/sample/removal'), env.b, 'POST /sample/removal'),
      ),
  },

  'GET /settings': {
    access: 'tenant',
    crossTenant: async (env) => clean(await env.ownerA.get('/settings'), env.b, 'GET /settings'),
  },

  'GET /stock-record-layout': {
    access: 'tenant',
    crossTenant: async (env) =>
      clean(await env.ownerA.get('/stock-record-layout'), env.b, 'GET /stock-record-layout'),
  },

  'PUT /stock-record-layout': {
    access: 'tenant',
    crossTenant: (env) =>
      unchanged(
        env,
        'SELECT row_to_json(t)::text AS value FROM tenants t WHERE id = $1',
        [env.b.tenantId],
        async () => {
          const column = (key: string) => [{ key, label: key, shown: true }];
          const body = { daily: column('day'), monthly: column('month'), monthStartDay: 1 };
          return clean(
            await env.ownerA.request('PUT', '/stock-record-layout', body),
            env.b,
            'PUT /stock-record-layout',
          );
        },
      ),
  },

  'PATCH /settings': {
    access: 'tenant',
    crossTenant: (env) =>
      unchanged(
        env,
        'SELECT row_to_json(t)::text AS value FROM tenants t WHERE id = $1',
        [env.b.tenantId],
        async () =>
          clean(
            await env.ownerA.patch('/settings', { receiptFooter: 'Thank you' }),
            env.b,
            'PATCH /settings',
          ),
      ),
  },

  'GET /settings/daily-summary': {
    access: 'tenant',
    crossTenant: async (env) => {
      // NOT-04: an owner's only.
      const path = '/settings/daily-summary';
      const refused = await env.managerA.get(path);
      return [
        ...(await clean(await env.ownerA.get(path), env.b, `GET ${path}`)),
        ...(refused.status === 403 ? [] : [`GET ${path}: a manager got ${refused.status}`]),
      ];
    },
  },

  'PUT /settings/daily-summary': {
    access: 'tenant',
    crossTenant: (env) =>
      unchanged(
        env,
        'SELECT row_to_json(t)::text AS value FROM tenants t WHERE id = $1',
        [env.b.tenantId],
        async () =>
          clean(
            await env.ownerA.request('PUT', '/settings/daily-summary', { time: '21:15' }),
            env.b,
            'PUT /settings/daily-summary',
          ),
      ),
  },

  'POST /settings/logo-upload': {
    access: 'tenant',
    crossTenant: async (env) => {
      const response = await env.ownerA.post('/settings/logo-upload', { contentType: 'image/png' });
      const text = await response.text();
      const failures = leaks(text, env.b);
      if (response.status !== 201 || !text.includes(env.a.tenantId)) {
        failures.push(
          `upload URL is not under A's prefix: ${response.status} ${text.slice(0, 200)}`,
        );
      }
      return failures;
    },
  },

  'POST /settings/logo': {
    access: 'tenant',
    crossTenant: (env) =>
      unchanged(
        env,
        'SELECT logo AS value FROM tenants WHERE id = $1',
        [env.b.tenantId],
        async () =>
          refused(
            await env.ownerA.post('/settings/logo', {
              key: `../${env.b.tenantId}/branding/logo.png`,
            }),
            env.b,
            "point A's logo at B's files",
          ),
      ),
  },

  'GET /sync/jwks': {
    access: 'public',
    reason: 'The public half of the sync signing key, for the PowerSync service (DEV-02).',
  },

  'POST /sync/token': {
    access: 'tenant',
    // A's device gets a token whose claims name A's tenant and A's device's station only.
    crossTenant: async (env) => {
      const response = await env.deviceA.post('/sync/token');
      const text = await response.text();
      const failures = leaks(text, env.b);
      if (response.status !== 200) {
        return [...failures, `sync token: ${response.status} ${text.slice(0, 200)}`];
      }
      const { token } = JSON.parse(text) as { token: string };
      const claims = Buffer.from(token.split('.')[1]!, 'base64url').toString();
      failures.push(...leaks(claims, env.b));
      const parsed = JSON.parse(claims) as { tenant_id: string; station_ids: string[] };
      if (parsed.tenant_id !== env.a.tenantId || parsed.station_ids.join() !== env.a.stationId) {
        failures.push(`token claims are not A's: ${claims}`);
      }
      return failures;
    },
  },

  'GET /shifts/approvals': {
    access: 'tenant',
    crossTenant: async (env) => {
      await pendingShiftOfB(env);
      return [
        ...(await clean(await env.ownerA.get('/shifts/approvals'), env.b, 'GET /shifts/approvals')),
        ...(await clean(
          await env.managerA.get('/shifts/approvals'),
          env.b,
          'GET /shifts/approvals (mgr)',
        )),
      ];
    },
  },

  'POST /expenses/:expenseId/decision': {
    access: 'tenant',
    crossTenant: async (env) => {
      const id = await pendingExpenseOfB(env);
      const what = 'POST /expenses/:expenseId/decision';
      return unchanged(
        env,
        'SELECT count(*) AS value FROM expense_decisions WHERE expense_id = $1',
        [id],
        async () => {
          const failures: string[] = [];
          for (const caller of [env.ownerA, env.managerA]) {
            const response = await caller.post(`/expenses/${id}/decision`, {
              decision: 'approved',
            });
            if (response.status !== 404)
              failures.push(`${what}: expected 404, got ${response.status}`);
            failures.push(...(await refused(response, env.b, what)));
          }
          return failures;
        },
      );
    },
  },

  'POST /shifts/approvals/:declarationId/decision': {
    access: 'tenant',
    crossTenant: async (env) => {
      const id = await pendingShiftOfB(env);
      const what = 'POST /shifts/approvals/:declarationId/decision';
      return unchanged(
        env,
        // Business B's decisions only: another test file may add its own meanwhile.
        `SELECT s.status || (SELECT count(*) FROM shift_decisions WHERE tenant_id = $2) AS value
         FROM shift_declarations d JOIN shifts s ON s.id = d.shift_id WHERE d.id = $1`,
        [id, env.b.tenantId],
        async () => {
          const failures: string[] = [];
          for (const caller of [env.ownerA, env.managerA]) {
            const response = await caller.post(`/shifts/approvals/${id}/decision`, {
              decision: 'approve',
              comment: 'Not mine',
            });
            if (response.status !== 404)
              failures.push(`${what}: expected 404, got ${response.status}`);
            failures.push(...(await refused(response, env.b, what)));
          }
          return failures;
        },
      );
    },
  },

  'POST /shifts/:shiftId/reopen': {
    access: 'tenant',
    crossTenant: (env) => notTheirShift(env, 'reopen', { reason: 'Not mine' }),
  },

  'POST /shifts/:shiftId/corrections': {
    access: 'tenant',
    crossTenant: (env) =>
      notTheirShift(env, 'corrections', {
        nozzles: [{ nozzleId: randomUUID(), openingMeter: '1', closingMeter: '2' }],
        cardKobo: '0',
        transferKobo: '0',
        declaredCashKobo: '0',
      }),
  },

  'GET /shifts/reports': {
    access: 'tenant',
    crossTenant: async (env) => {
      await pendingShiftOfB(env);
      const failures: string[] = [];
      const today = new Date().toISOString().slice(0, 10);
      for (const caller of [env.ownerA, env.managerA]) {
        const what = 'GET /shifts/reports';
        const response = await caller.get(
          `/shifts/reports?stationId=${env.b.stationId}&tradingDay=${today}`,
        );
        if (response.status !== 404) failures.push(`${what}: expected 404, got ${response.status}`);
        failures.push(...(await refused(response, env.b, what)));
      }
      return failures;
    },
  },

  'GET /overview': {
    access: 'tenant',
    crossTenant: async (env) => {
      // RPT-01, RPT-14: the day of B's waiting shift, asked by A's owner (every station of A) and manager.
      await pendingShiftOfB(env);
      const failures: string[] = [];
      const today = new Date().toISOString().slice(0, 10);
      for (const caller of [env.ownerA, env.managerA]) {
        const what = 'GET /overview';
        const response = await caller.get(`/overview?tradingDay=${today}`);
        if (response.status !== 200) failures.push(`${what}: expected 200, got ${response.status}`);
        failures.push(...leaks(await response.text(), env.b).map((leak) => `${what}: ${leak}`));
      }
      return failures;
    },
  },

  'GET /overview/trend': {
    access: 'tenant',
    crossTenant: async (env) => {
      // RPT-01, RPT-14: with B's waiting shift in the days, A sees nothing of it, and B's station is no such station.
      await pendingShiftOfB(env);
      const failures: string[] = [];
      for (const caller of [env.ownerA, env.managerA]) {
        const what = 'GET /overview/trend';
        for (const [path, status] of [
          ['/overview/trend', 200],
          [`/overview/trend?stationId=${env.b.stationId}`, 404],
        ] as const) {
          const response = await caller.get(path);
          if (response.status !== status)
            failures.push(`${what}: expected ${status}, got ${response.status}`);
          failures.push(...leaks(await response.text(), env.b).map((leak) => `${what}: ${leak}`));
        }
      }
      return failures;
    },
  },

  'GET /shifts/:shiftId/sales': {
    access: 'tenant',
    crossTenant: async (env) => {
      // SHF-15, RPT-14: B's waiting shift, asked for by id by A's owner and manager, is no such shift.
      const declarationId = await pendingShiftOfB(env);
      const shiftId = await withClient(
        env.adminUrl,
        async (admin) =>
          (
            await admin.query<{ id: string }>(
              'SELECT shift_id AS id FROM shift_declarations WHERE id = $1',
              [declarationId],
            )
          ).rows[0]!.id,
      );
      const failures: string[] = [];
      for (const caller of [env.ownerA, env.managerA]) {
        const what = 'GET /shifts/:shiftId/sales';
        const response = await caller.get(`/shifts/${shiftId}/sales`);
        if (response.status !== 404) failures.push(`${what}: expected 404, got ${response.status}`);
        failures.push(...leaks(await response.text(), env.b).map((leak) => `${what}: ${leak}`));
      }
      return failures;
    },
  },

  'GET /overview/shifts/:shiftId': {
    access: 'tenant',
    crossTenant: async (env) => {
      // RPT-01, RPT-14: B's waiting shift, asked for by id by A's owner and manager, is no such shift.
      const declarationId = await pendingShiftOfB(env);
      const shiftId = await withClient(
        env.adminUrl,
        async (admin) =>
          (
            await admin.query<{ id: string }>(
              'SELECT shift_id AS id FROM shift_declarations WHERE id = $1',
              [declarationId],
            )
          ).rows[0]!.id,
      );
      const failures: string[] = [];
      for (const caller of [env.ownerA, env.managerA]) {
        const what = 'GET /overview/shifts/:shiftId';
        const response = await caller.get(`/overview/shifts/${shiftId}`);
        if (response.status !== 404) failures.push(`${what}: expected 404, got ${response.status}`);
        failures.push(...leaks(await response.text(), env.b).map((leak) => `${what}: ${leak}`));
      }
      return failures;
    },
  },

  'POST /shifts/terminal-totals': {
    access: 'tenant',
    crossTenant: async (env) => {
      const declarationId = await pendingShiftOfB(env);
      const what = 'POST /shifts/terminal-totals';
      return unchanged(
        env,
        // Business B's terminal totals only: another test file may add its own meanwhile.
        `SELECT (SELECT shift_id FROM shift_declarations WHERE id = $1)::text
           || (SELECT count(*) FROM terminal_totals WHERE tenant_id = $2) AS value`,
        [declarationId, env.b.tenantId],
        async () => {
          const failures: string[] = [];
          const [shift] = await withClient(
            env.adminUrl,
            async (admin) =>
              (
                await admin.query<{ id: string }>(
                  'SELECT shift_id AS id FROM shift_declarations WHERE id = $1',
                  [declarationId],
                )
              ).rows,
          );
          for (const caller of [env.ownerA, env.managerA])
            for (const [stationId, shiftId] of [
              [env.b.stationId, null],
              [env.b.stationId, shift!.id],
              [env.a.stationId, shift!.id],
            ] as const) {
              const response = await caller.post('/shifts/terminal-totals', {
                stationId,
                shiftId,
                tradingDay: '2026-12-19',
                label: 'POS 1',
                totalKobo: '100',
              });
              if (response.status !== 404 && response.status !== 403)
                failures.push(`${what}: expected 403 or 404, got ${response.status}`);
              failures.push(...(await refused(response, env.b, what)));
            }
          return failures;
        },
      );
    },
  },

  'GET /sync/pin-approvals': {
    access: 'tenant',
    crossTenant: async (env) => {
      await pinApprovalOfB(env);
      const what = 'GET /sync/pin-approvals';
      return [
        ...(await clean(await env.ownerA.get('/sync/pin-approvals'), env.b, what)),
        ...(await clean(await env.managerA.get('/sync/pin-approvals'), env.b, what)),
      ];
    },
  },

  'POST /sync/pin-approvals/:id/not-me': {
    access: 'tenant',
    crossTenant: async (env) => {
      const id = await pinApprovalOfB(env);
      const what = 'POST /sync/pin-approvals/:id/not-me';
      return unchanged(
        env,
        'SELECT count(*)::text AS value FROM pin_approval_denials WHERE approval_id = $1',
        [id],
        async () => {
          const failures: string[] = [];
          for (const caller of [env.ownerA, env.managerA]) {
            const response = await caller.post(`/sync/pin-approvals/${id}/not-me`, {});
            if (response.status !== 404)
              failures.push(`${what}: expected 404, got ${response.status}`);
            failures.push(...(await refused(response, env.b, what)));
          }
          return failures;
        },
      );
    },
  },

  'GET /sync/attention': {
    access: 'tenant',
    // B has a refused upload; neither of A's sync.attention.view holders (the owner company-wide,
    // the station manager at A's station) sees any of it.
    crossTenant: async (env) => {
      await withClient(env.adminUrl, (admin) =>
        admin.query(
          `INSERT INTO sync_uploads (tenant_id, device_id, op_id, op, table_name, record_id, payload,
             client_created_at, created_by, status, code, reason)
           VALUES ($1, $2, $3, 'PUT', 'probe', $4, '{}', now(), $5, 'rejected', 'PERMISSION_DENIED', 'x')`,
          [
            env.b.tenantId,
            env.b.device.id,
            `cross-tenant-attention-${Date.now()}`,
            env.b.stationId,
            env.b.attendant.userId,
          ],
        ),
      );
      return [
        ...(await clean(await env.ownerA.get('/sync/attention'), env.b, 'GET /sync/attention')),
        ...(await clean(
          await env.managerA.get('/sync/attention'),
          env.b,
          'GET /sync/attention (mgr)',
        )),
      ];
    },
  },

  'GET /sync/attention/summary': {
    access: 'tenant',
    // B gets one more refused upload; the open count A's owner and station manager see stays the same.
    crossTenant: async (env) => {
      const failures: string[] = [];
      for (const [caller, what] of [
        [env.ownerA, 'GET /sync/attention/summary'],
        [env.managerA, 'GET /sync/attention/summary (mgr)'],
      ] as const) {
        const before = await (await caller.get('/sync/attention/summary')).text();
        await refuseForB(env);
        const response = await caller.get('/sync/attention/summary');
        const after = await response.clone().text();
        failures.push(...(await clean(response, env.b, what)));
        if (before !== after) failures.push(`${what}: B's upload counted: ${before} -> ${after}`);
      }
      return failures;
    },
  },

  'POST /sync/attention/dealt': {
    access: 'tenant',
    // Neither holder of sync.attention.decide in A finds B's refused upload, and nothing is marked.
    crossTenant: async (env) => {
      const id = await refuseForB(env);
      return unchanged(
        env,
        'SELECT count(*)::text AS value FROM sync_attention_dealt WHERE upload_id = $1',
        [id],
        async () => {
          const failures: string[] = [];
          for (const caller of [env.ownerA, env.managerA]) {
            const response = await caller.post('/sync/attention/dealt', { ids: [id] });
            const what = 'POST /sync/attention/dealt';
            if (response.status !== 404)
              failures.push(`${what}: expected 404, got ${response.status}`);
            failures.push(...(await refused(response, env.b, what)));
          }
          return failures;
        },
      );
    },
  },

  'POST /sync/attention/:id/approve': {
    access: 'tenant',
    crossTenant: (env) => decideHeldOfB(env, 'approve'),
  },

  'POST /sync/attention/:id/refuse': {
    access: 'tenant',
    crossTenant: (env) => decideHeldOfB(env, 'refuse'),
  },

  'POST /sync/decisions': {
    access: 'tenant',
    // A's device asks about B's change by its exact opId and is told nothing.
    crossTenant: async (env) => {
      const { opId } = await holdForB(env);
      const response = await env.deviceA.post('/sync/decisions', { opIds: [opId] });
      const text = await response.text();
      return text === '{"decisions":[]}' && response.status === 200
        ? []
        : [`POST /sync/decisions: ${response.status} ${text.slice(0, 200)}`];
    },
  },

  'POST /sync/upload': {
    access: 'tenant',
    // A's device journals into A only, and a credential pairing A's tenant with B's device is
    // refused without writing anything for B, live or removed. DEV-06 (ADR 0010): A's device with
    // only its credential cannot name B's attendant as a creator.
    crossTenant: (env) =>
      unchanged(
        env,
        'SELECT count(*) AS value FROM sync_uploads WHERE tenant_id = $1',
        [env.b.tenantId],
        async () => {
          const entry = {
            opId: `cross-tenant-${Date.now()}`,
            op: 'PUT',
            table: 'probe',
            id: env.b.stationId,
            data: {},
            createdAt: new Date().toISOString(),
          };
          const signedOut = [
            ...(await refused(
              await client(env.baseUrl).request(
                'POST',
                '/sync/upload',
                { entries: [{ ...entry, createdBy: env.b.attendant.userId }] },
                {
                  'x-device-credential': `${env.a.tenantId}.${env.b.device.id}.${env.b.device.secret}`,
                },
              ),
              env.b,
              "B's live device under A's tenant",
            )),
            ...(await noLeak(
              await client(env.baseUrl).request(
                'POST',
                '/sync/upload',
                {
                  entries: [
                    { ...entry, opId: `${entry.opId}-b`, createdBy: env.b.attendant.userId },
                  ],
                },
                { 'x-device-credential': env.a.device.credential },
              ),
              env.b,
              "A's signed-out device naming B's attendant",
            )),
          ];
          await withClient(env.adminUrl, (admin) =>
            admin.query('UPDATE devices SET revoked_at = now() WHERE id = $1', [env.b.device.id]),
          );
          try {
            return [
              ...signedOut,
              ...(await noLeak(
                await env.deviceA.post('/sync/upload', { entries: [entry] }),
                env.b,
                'upload from A',
              )),
              ...(await refused(
                await client(env.baseUrl).request(
                  'POST',
                  '/sync/upload',
                  { entries: [entry] },
                  {
                    'x-device-credential': `${env.a.tenantId}.${env.b.device.id}.${env.b.device.secret}`,
                  },
                ),
                env.b,
                "B's removed device under A's tenant",
              )),
            ];
          } finally {
            await withClient(env.adminUrl, (admin) =>
              admin.query('UPDATE devices SET revoked_at = NULL WHERE id = $1', [env.b.device.id]),
            );
          }
        },
      ),
  },

  // SET-01 to SET-14.
  'GET /stations/details': servesOwnSetup((env) => env.ownerA.get('/stations/details')),
  'GET /stations/:id': refusesSetup(async (env) => [
    { what: "B's station", response: await env.ownerA.get(`/stations/${env.b.stationId}`) },
  ]),
  'POST /stations': servesOwnSetup((env) => env.ownerA.post('/stations', newStation)),
  'PATCH /stations/:id': refusesSetup(async (env) => [
    {
      what: "rename B's station",
      response: await env.ownerA.patch(`/stations/${env.b.stationId}`, { name: 'Taken' }),
    },
  ]),
  'POST /stations/:id/tanks': refusesSetup(async (env, a, b) => [
    {
      what: "a tank at B's station",
      response: await env.ownerA.post(`/stations/${env.b.stationId}/tanks`, {
        name: 'T',
        productId: a.fuelProductId,
        capacityMilli: '1000',
      }),
    },
    {
      what: "a tank of B's product",
      response: await env.ownerA.post(`/stations/${env.a.stationId}/tanks`, {
        name: 'T',
        productId: b.fuelProductId,
        capacityMilli: '1000',
      }),
    },
  ]),
  'POST /stations/:id/pumps': refusesSetup(async (env, a, b) => [
    {
      what: "a pump at B's station",
      response: await env.ownerA.post(`/stations/${env.b.stationId}/pumps`, {
        name: 'P',
        nozzles: [{ name: 'N', tankId: a.tankId, startingMeter: '0' }],
      }),
    },
    {
      what: "a pump on B's tank",
      response: await env.ownerA.post(`/stations/${env.a.stationId}/pumps`, {
        name: 'P',
        nozzles: [{ name: 'N', tankId: b.tankId, startingMeter: '0' }],
      }),
    },
  ]),
  'PATCH /tanks/:id': refusesSetup(async (env, _a, b) => [
    { what: "B's tank", response: await env.ownerA.patch(`/tanks/${b.tankId}`, { name: 'X' }) },
  ]),
  'PUT /tanks/:id/calibration': refusesSetup(async (env, _a, b) => [
    {
      what: "B's chart",
      response: await env.ownerA.request('PUT', `/tanks/${b.tankId}/calibration`, {
        rows: [
          { dipMm: 0, volumeMilli: '0' },
          { dipMm: 10, volumeMilli: '1000' },
        ],
      }),
    },
  ]),
  'PATCH /pumps/:id': refusesSetup(async (env, _a, b) => [
    { what: "B's pump", response: await env.ownerA.patch(`/pumps/${b.pumpId}`, { name: 'X' }) },
  ]),
  'POST /pumps/:id/service': refusesSetup(async (env, _a, b) => [
    {
      what: "B's pump out of service",
      response: await env.ownerA.post(`/pumps/${b.pumpId}/service`, {
        outOfService: true,
        reason: 'x',
      }),
    },
    {
      what: "B's pump out of service, by A's manager",
      response: await env.managerA.post(`/pumps/${b.pumpId}/service`, {
        outOfService: true,
        reason: 'x',
      }),
    },
  ]),
  'POST /pumps/:id/nozzles': refusesSetup(async (env, a, b) => [
    {
      what: "a nozzle on B's pump",
      response: await env.ownerA.post(`/pumps/${b.pumpId}/nozzles`, {
        name: 'N',
        tankId: a.tankId,
        startingMeter: '0',
      }),
    },
    {
      what: "a nozzle on B's tank",
      response: await env.ownerA.post(`/pumps/${a.pumpId}/nozzles`, {
        name: 'N',
        tankId: b.tankId,
        startingMeter: '0',
      }),
    },
  ]),
  'PATCH /nozzles/:id': refusesSetup(async (env, a, b) => [
    {
      what: "B's nozzle",
      response: await env.ownerA.patch(`/nozzles/${b.nozzleId}`, { name: 'X' }),
    },
    {
      what: "A's nozzle onto B's tank",
      response: await env.ownerA.patch(`/nozzles/${a.nozzleId}`, { tankId: b.tankId }),
    },
  ]),
  'GET /nozzles/:id/meter-resets': refusesSetup(async (env, _a, b) => [
    {
      what: "B's meter resets",
      response: await env.ownerA.get(`/nozzles/${b.nozzleId}/meter-resets`),
    },
  ]),
  'POST /nozzles/:id/meter-resets': refusesSetup(async (env, _a, b) => [
    {
      what: "reset B's meter",
      response: await env.ownerA.post(`/nozzles/${b.nozzleId}/meter-resets`, {
        oldFinal: '200',
        newStart: '0',
        reason: 'x',
      }),
    },
  ]),
  'POST /meter-resets/photo-upload': servesOwnSetup((env) =>
    env.ownerA.post('/meter-resets/photo-upload', { contentType: 'image/png' }),
  ),
  'GET /products': servesOwnSetup((env) => env.ownerA.get('/products')),
  'POST /products': servesOwnSetup((env) =>
    env.ownerA.post('/products', { name: 'CNG', unit: 'scm' }),
  ),
  'PATCH /products/:id': refusesSetup(async (env, _a, b) => [
    {
      what: "B's fuel product",
      response: await env.ownerA.patch(`/products/${b.fuelProductId}`, { name: 'X' }),
    },
  ]),
  'GET /catalogue': servesOwnSetup((env) => env.ownerA.get('/catalogue?limit=200')),
  'GET /catalogue/options': servesOwnSetup((env) => env.ownerA.get('/catalogue/options')),
  'POST /catalogue/categories': servesOwnSetup((env) =>
    env.ownerA.post('/catalogue/categories', { name: `Ref of ${env.a.name} too` }),
  ),
  'POST /catalogue/categories/starter': servesOwnSetup((env) =>
    env.ownerA.post('/catalogue/categories/starter', { keys: [STARTER_CATEGORIES[0]!.key] }),
  ),
  'PATCH /catalogue/categories/:id': refusesSetup(async (env, _a, b) => [
    {
      what: "B's category",
      response: await env.ownerA.patch(`/catalogue/categories/${b.categoryId}`, { name: 'X' }),
    },
  ]),
  'POST /catalogue/custom-fields': servesOwnSetup((env) =>
    env.ownerA.post('/catalogue/custom-fields', { name: 'Shelf' }),
  ),
  'PATCH /catalogue/custom-fields/:id': refusesSetup(async (env, _a, b) => [
    {
      what: "B's custom field",
      response: await env.ownerA.patch(`/catalogue/custom-fields/${b.fieldId}`, { name: 'X' }),
    },
  ]),
  'GET /catalogue/import/template': servesOwnSetup((env) =>
    env.ownerA.get('/catalogue/import/template'),
  ),
  'POST /catalogue/import/check': servesOwnSetup((env) =>
    env.ownerA.upload('/catalogue/import/check', csvFile('Name,Base unit\nWater,bottle\n')),
  ),
  'POST /catalogue/import': servesOwnSetup((env) =>
    env.ownerA.upload('/catalogue/import', csvFile('Name,Base unit\nImported water,bottle\n')),
  ),
  'GET /catalogue/:id': refusesSetup(async (env, _a, b) => [
    { what: "B's item", response: await env.ownerA.get(`/catalogue/${b.itemId}`) },
  ]),
  'POST /catalogue': refusesSetup(async (env, _a, b) => [
    {
      what: "an item in B's category",
      response: await env.ownerA.post('/catalogue', {
        name: 'Mine',
        unit: 'piece',
        categoryId: b.categoryId,
      }),
    },
    {
      what: "an item with B's custom field",
      response: await env.ownerA.post('/catalogue', {
        name: 'Mine',
        unit: 'piece',
        customFields: { [b.fieldId]: 'x' },
      }),
    },
    {
      what: "a reorder level at B's station",
      response: await env.ownerA.post('/catalogue', {
        name: 'Mine',
        unit: 'piece',
        reorderLevels: [{ stationId: env.b.stationId, levelMilli: '1000' }],
      }),
    },
  ]),
  'PATCH /catalogue/:id': refusesSetup(async (env, _a, b) => [
    { what: "B's item", response: await env.ownerA.patch(`/catalogue/${b.itemId}`, { name: 'X' }) },
  ]),
  'GET /prices': {
    access: 'tenant',
    crossTenant: async (env) => {
      const { b } = await setupOf(env);
      const own = await env.ownerA.get('/prices');
      const text = await own.clone().text();
      return [
        ...(await clean(own, env.b, 'GET /prices')),
        ...(text.includes(b.fuelProductId) ? ["GET /prices names B's product"] : []),
        ...(await refused(
          await env.ownerA.get(`/prices?productId=${b.fuelProductId}`),
          env.b,
          "prices of B's product",
        )),
      ];
    },
  },
  'POST /prices': refusesSetup(async (env, a, b) => [
    {
      what: "a price for B's product",
      response: await env.ownerA.post('/prices', {
        productId: b.fuelProductId,
        stationIds: null,
        priceKobo: '100',
      }),
    },
    {
      what: "a price at B's station",
      response: await env.ownerA.post('/prices', {
        productId: a.fuelProductId,
        stationIds: [env.a.stationId, env.b.stationId],
        priceKobo: '100',
      }),
    },
  ]),
  'POST /prices/:id/cancel': refusesSetup(async (env, _a, b) => [
    {
      what: "cancel B's scheduled price",
      response: await env.ownerA.post(`/prices/${b.scheduledPriceId}/cancel`, {}),
    },
  ]),
  'POST /prices/return-to-company': refusesSetup(async (env, a, b) => [
    {
      what: "end B's station price",
      response: await env.ownerA.post('/prices/return-to-company', {
        productId: b.fuelProductId,
        stationId: env.b.stationId,
      }),
    },
    {
      what: "end a price at B's station",
      response: await env.ownerA.post('/prices/return-to-company', {
        productId: a.fuelProductId,
        stationId: env.b.stationId,
      }),
    },
    {
      what: "end B's station price, by A's manager",
      response: await env.managerA.post('/prices/return-to-company', {
        productId: b.fuelProductId,
        stationId: env.b.stationId,
      }),
    },
  ]),
  'GET /prices/history': {
    access: 'tenant',
    crossTenant: async (env) => {
      const { b } = await setupOf(env);
      return [
        ...(await clean(await env.ownerA.get('/prices/history'), env.b, 'history')),
        ...(await clean(await env.ownerA.get('/prices/history?format=csv'), env.b, 'history CSV')),
        ...(await noLeak(
          await env.ownerA.get(`/prices/history?stationId=${env.b.stationId}`),
          env.b,
          "history of B's station",
        )),
        ...(await noLeak(
          await env.ownerA.get(`/prices/history?productId=${b.fuelProductId}`),
          env.b,
          "history of B's product",
        )),
      ];
    },
  },
  'GET /notifications': {
    access: 'tenant',
    crossTenant: async (env) => {
      const id = await notificationOfB(env);
      const failures: string[] = [];
      for (const caller of [env.ownerA, env.deviceA]) {
        const response = await caller.get('/notifications');
        if ((await response.clone().text()).includes(id)) failures.push('inbox names B’s');
        failures.push(...(await clean(response, env.b, 'GET /notifications')));
      }
      return failures;
    },
  },
  'POST /notifications/read': {
    access: 'tenant',
    crossTenant: async (env) => {
      const id = await notificationOfB(env);
      return unchanged(
        env,
        'SELECT count(*) AS value FROM notification_reads WHERE notification_id = $1',
        [id],
        async () =>
          refused(
            await env.ownerA.post('/notifications/read', { ids: [id] }),
            env.b,
            'read B’s notification',
          ),
      );
    },
  },
  'GET /notifications/preferences': {
    access: 'tenant',
    crossTenant: async (env) =>
      clean(await env.ownerA.get('/notifications/preferences'), env.b, 'preferences'),
  },
  // Names no one: it is always the caller's own choice. B's stay as they were.
  'PUT /notifications/preferences': {
    access: 'tenant',
    crossTenant: (env) =>
      unchanged(
        env,
        'SELECT count(*) AS value FROM notification_preferences WHERE tenant_id = $1',
        [env.b.tenantId],
        async () =>
          clean(
            await env.ownerA.request('PUT', '/notifications/preferences', {
              type: 'long_shift',
              channel: 'email',
              enabled: true,
            }),
            env.b,
            'own preference',
          ),
      ),
  },
  'GET /notifications/push': {
    access: 'tenant',
    crossTenant: async (env) =>
      clean(await env.ownerA.get('/notifications/push'), env.b, 'push settings'),
  },
  // A browser B's owner uses, now turned on by A's: B's stays B's, and only B's own alerts go to it.
  'POST /notifications/push': {
    access: 'tenant',
    crossTenant: (env) =>
      withPushOfB(env, async (browser) =>
        clean(await env.ownerA.post('/notifications/push', browser), env.b, 'push on'),
      ),
  },
  'POST /notifications/push/off': {
    access: 'tenant',
    crossTenant: (env) =>
      withPushOfB(env, async ({ endpoint }) =>
        clean(await env.ownerA.post('/notifications/push/off', { endpoint }), env.b, 'push off'),
      ),
  },
  ...WET_STOCK_ROUTES,
  ...DOCUMENT_ROUTES,
  ...EXPENSE_ROUTES,
  ...BANK_ROUTES,
  ...billingRoutes({ clean, refused, unchanged }),
  ...PLATFORM_ROUTES,
  ...licenceRoutes({ clean, refused, unchanged }),
  ...supportRoutes({ clean, refused, unchanged }),
  ...martRoutes({ clean, refused, unchanged }),
  ...martStockRoutes({ clean, refused, unchanged }),
  ...reportRoutes({ clean, refused }, pendingShiftOfB),
};

/** Runs it with the address of a browser B's owner gets push messages in, which must stay as it was. */
async function withPushOfB(
  env: TwoTenants,
  run: (browser: {
    kind: 'browser';
    endpoint: string;
    keys: { p256dh: string; auth: string };
  }) => Promise<string[]>,
): Promise<string[]> {
  const endpoint = `https://fcm.googleapis.com/fcm/send/${randomUUID()}`;
  const keys = { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) };
  await withClient(env.adminUrl, (admin) =>
    admin.query(
      `INSERT INTO push_tokens (tenant_id, user_id, kind, token, p256dh, auth, session_id)
       VALUES ($1, $2, 'web', $3, $4, $5, gen_random_uuid())`,
      [env.b.tenantId, env.b.owner.userId, endpoint, keys.p256dh, keys.auth],
    ),
  );
  return unchanged(
    env,
    'SELECT row_to_json(p)::text AS value FROM push_tokens p WHERE tenant_id = $1 AND token = $2',
    [env.b.tenantId, endpoint],
    () => run({ kind: 'browser', endpoint, keys }),
  );
}
