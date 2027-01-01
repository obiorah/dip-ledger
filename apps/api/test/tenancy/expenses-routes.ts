// PLT-01 cross-tenant checks for the back office's expenses (EXP1-01, EXP1-02, EXP1-05). routes.ts spreads
// them in. POST /expenses/:expenseId/decision is in routes.ts.
import { randomUUID } from 'node:crypto';
import { withClient } from '@dip-ledger/db/testing';
import { leaks, type ApiClient } from '../support/world.js';
import type { RouteEntry, TwoTenants } from './routes.js';

const PAYEE = 'Payee of business B';

/** An expense of B's, straight into B's rows, and the category it uses. */
async function expenseOfB({ adminUrl, b }: TwoTenants) {
  const id = randomUUID();
  return withClient(adminUrl, async (admin) => {
    const { rows } = await admin.query<{ category_id: string }>(
      `INSERT INTO expenses (id, tenant_id, station_id, category_id, amount_kobo, payee, source, spent_on,
         made_at, trading_day, limit_kobo, created_by)
       SELECT $1, $2, $3, c.id, 1500000, $5, 'bank_transfer', current_date, now(), current_date,
         2000000, $4
       FROM expense_categories c WHERE c.tenant_id = $2 ORDER BY c.id LIMIT 1
       RETURNING category_id`,
      [id, b.tenantId, b.stationId, b.manager.userId, PAYEE],
    );
    return { expenseId: id, categoryId: rows[0]!.category_id };
  });
}

/** B's categories and settings, as one value that must not change. */
async function stateOfB({ adminUrl, b }: TwoTenants): Promise<string> {
  return withClient(adminUrl, async (admin) => {
    const { rows } = await admin.query<{ value: string }>(
      `SELECT (SELECT string_agg(name || coalesce(archived_at::text, ''), ',' ORDER BY id)
                 FROM expense_categories WHERE tenant_id = $1)
              || '|' || (SELECT count(*) FROM expense_settings WHERE tenant_id = $1) AS value`,
      [b.tenantId],
    );
    return rows[0]!.value;
  });
}

const period = () => {
  const day = Date.now();
  const iso = (at: number) => new Date(at).toISOString().slice(0, 10);
  return `from=${iso(day - 3 * 86_400_000)}&to=${iso(day + 3 * 86_400_000)}`;
};

/** Fails unless every response names nothing of B, and B's rows stay as they were. */
function checked(
  act: (
    env: TwoTenants,
    ofB: { expenseId: string; categoryId: string },
  ) => Promise<{ what: string; response: Response; expect: 'success' | 'not found' | 'refused' }[]>,
): RouteEntry {
  return {
    access: 'tenant',
    crossTenant: async (env) => {
      const ofB = await expenseOfB(env);
      const before = await stateOfB(env);
      const failures: string[] = [];
      for (const { what, response, expect } of await act(env, ofB)) {
        const text = await response.text();
        failures.push(...leaks(text, env.b).map((each) => `${what}: ${each}`));
        for (const id of [ofB.expenseId, ofB.categoryId, PAYEE])
          if (text.includes(id)) failures.push(`${what}: names B's ${id}`);
        const ok =
          expect === 'success'
            ? response.status >= 200 && response.status < 300
            : expect === 'not found'
              ? response.status === 404
              : response.status >= 400 && response.status < 500;
        if (!ok)
          failures.push(
            `${what}: expected ${expect}, got ${response.status} ${text.slice(0, 200)}`,
          );
      }
      const after = await stateOfB(env);
      if (before !== after) failures.push(`B's data changed: ${before} -> ${after}`);
      return failures;
    },
  };
}

const both = (env: TwoTenants): [string, ApiClient][] => [
  ['owner', env.ownerA],
  ['manager', env.managerA],
];

export const EXPENSE_ROUTES: Record<string, RouteEntry> = {
  'GET /expenses': checked(async (env) => [
    ...(await Promise.all(
      both(env).map(async ([who, caller]) => ({
        what: `GET /expenses as ${who}`,
        response: await caller.get(`/expenses?${period()}`),
        expect: 'success' as const,
      })),
    )),
    {
      what: "GET /expenses at B's station",
      response: await env.ownerA.get(`/expenses?${period()}&stationId=${env.b.stationId}`),
      expect: 'not found',
    },
  ]),

  // EXP1-01 (CTO, 1 Jan 2027): the web form records only at A's own stations and with A's categories.
  'POST /expenses': checked(async (env, ofB) => {
    const [category] = await withClient(
      env.adminUrl,
      async (admin) =>
        (
          await admin.query<{ id: string }>(
            'SELECT id FROM expense_categories WHERE tenant_id = $1 ORDER BY id LIMIT 1',
            [env.a.tenantId],
          )
        ).rows,
    );
    const expense = (stationId: string, categoryId: string) => ({
      id: randomUUID(),
      station_id: stationId,
      category_id: categoryId,
      amount_kobo: '150000',
      payee: 'Payee of A',
      source: 'bank_transfer',
      spent_on: new Date().toISOString().slice(0, 10),
      note: null,
    });
    return [
      {
        what: 'POST /expenses in A',
        response: await env.ownerA.post('/expenses', expense(env.a.stationId, category!.id)),
        expect: 'success',
      },
      {
        what: "POST /expenses at B's station",
        response: await env.ownerA.post('/expenses', expense(env.b.stationId, category!.id)),
        expect: 'refused',
      },
      {
        what: "POST /expenses with B's category",
        response: await env.ownerA.post('/expenses', expense(env.a.stationId, ofB.categoryId)),
        expect: 'not found',
      },
      {
        what: "POST /expenses reusing B's expense id",
        response: await env.ownerA.post('/expenses', {
          ...expense(env.a.stationId, category!.id),
          id: ofB.expenseId,
        }),
        expect: 'refused',
      },
    ];
  }),

  'GET /expenses/categories': checked(async (env) =>
    Promise.all(
      both(env).map(async ([who, caller]) => ({
        what: `GET /expenses/categories as ${who}`,
        response: await caller.get('/expenses/categories'),
        expect: 'success' as const,
      })),
    ),
  ),

  'POST /expenses/categories': checked(async (env) => [
    {
      what: 'POST /expenses/categories in A',
      response: await env.ownerA.post('/expenses/categories', {
        kind: 'operational',
        name: `Water ${randomUUID().slice(0, 8)}`,
      }),
      expect: 'success',
    },
  ]),

  'PATCH /expenses/categories/:categoryId': checked(async (env, ofB) => [
    {
      what: "PATCH B's category",
      response: await env.ownerA.patch(`/expenses/categories/${ofB.categoryId}`, {
        name: 'Renamed by A',
        archived: true,
      }),
      expect: 'not found',
    },
  ]),

  'GET /expenses/settings': checked(async (env) =>
    Promise.all(
      both(env).map(async ([who, caller]) => ({
        what: `GET /expenses/settings as ${who}`,
        response: await caller.get('/expenses/settings'),
        expect: 'success' as const,
      })),
    ),
  ),

  'GET /expenses/settings/:stationId/approvers': checked(async (env) => [
    {
      what: "GET the approvers of B's station",
      response: await env.ownerA.get(`/expenses/settings/${env.b.stationId}/approvers`),
      expect: 'not found',
    },
  ]),

  'PUT /expenses/settings/:stationId': checked(async (env) => [
    {
      what: "PUT B's station's limit",
      response: await env.ownerA.request('PUT', `/expenses/settings/${env.b.stationId}`, {
        auto_approve_limit_kobo: '100',
        approver_id: null,
      }),
      expect: 'not found',
    },
    {
      what: 'PUT a limit naming B’s manager as approver',
      response: await env.ownerA.request('PUT', `/expenses/settings/${env.a.stationId}`, {
        auto_approve_limit_kobo: '100',
        approver_id: env.b.manager.userId,
      }),
      // B's manager approves nothing in A.
      expect: 'refused',
    },
  ]),
};
