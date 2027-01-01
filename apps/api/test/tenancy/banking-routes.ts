// PLT-01 cross-tenant checks for the bank pages (RPT-09). routes.ts spreads them in.
import { randomUUID } from 'node:crypto';
import { withClient } from '@dip-ledger/db/testing';
import { leaks } from '../support/world.js';
import type { RouteEntry, TwoTenants } from './routes.js';

interface BankOf {
  accountId: string;
  lodgementId: string;
  reference: string;
}

/** A bank account with a lodgement, straight into the tenant's rows. */
async function bankOf(
  env: TwoTenants,
  { tenantId, stationId, owner }: TwoTenants['b'],
): Promise<BankOf> {
  const ids = { accountId: randomUUID(), lodgementId: randomUUID() };
  const reference = `Slip ${ids.lodgementId.slice(0, 8)}`;
  await withClient(env.adminUrl, async (admin) => {
    await admin.query(
      `INSERT INTO bank_accounts (id, tenant_id, bank_name, name, created_by) VALUES ($1, $2, 'Bank', $3, $4)`,
      [ids.accountId, tenantId, `Account ${ids.accountId}`, owner.userId],
    );
    await admin.query(
      `INSERT INTO lodgements (id, tenant_id, station_id, bank_account_id, amount_kobo, reference, lodged_on,
         trading_day, created_by)
       VALUES ($1, $2, $3, $4, 100000, $5, current_date, current_date, $6)`,
      [ids.lodgementId, tenantId, stationId, ids.accountId, reference, owner.userId],
    );
    await admin.query(
      `INSERT INTO lodgement_days (tenant_id, station_id, lodgement_id, covered_day, amount_kobo)
       VALUES ($1, $2, $3, current_date, 100000)`,
      [tenantId, stationId, ids.lodgementId],
    );
  });
  return { ...ids, reference };
}

/** B's bank rows, as one value that must not change. */
const stateOfB = ({ adminUrl, b }: TwoTenants) =>
  withClient(adminUrl, async (admin) => {
    const { rows } = await admin.query<{ value: string }>(
      `SELECT (SELECT string_agg(name || coalesce(archived_at::text, ''), ',' ORDER BY id)
                 FROM bank_accounts WHERE tenant_id = $1)
              || '|' || (SELECT count(*) FROM lodgements WHERE tenant_id = $1)
              || '|' || (SELECT count(*) FROM lodgement_reversals WHERE tenant_id = $1) AS value`,
      [b.tenantId],
    );
    return rows[0]!.value;
  });

interface Check {
  what: string;
  response: Response;
  expect: 'success' | 'not found';
}

function checked(act: (env: TwoTenants, a: BankOf, b: BankOf) => Promise<Check[]>): RouteEntry {
  return {
    access: 'tenant',
    crossTenant: async (env) => {
      const ofA = await bankOf(env, env.a);
      const ofB = await bankOf(env, env.b);
      const before = await stateOfB(env);
      const failures: string[] = [];
      for (const { what, response, expect } of await act(env, ofA, ofB)) {
        const text = await response.text();
        failures.push(...leaks(text, env.b).map((each) => `${what}: ${each}`));
        for (const id of [ofB.accountId, ofB.lodgementId, ofB.reference])
          if (text.includes(id)) failures.push(`${what}: names B's ${id}`);
        if (expect === 'success' ? !response.ok : response.status !== 404)
          failures.push(
            `${what}: expected ${expect}, got ${response.status} ${text.slice(0, 200)}`,
          );
      }
      if ((await stateOfB(env)) !== before) failures.push("B's bank rows changed");
      return failures;
    },
  };
}

const today = () => new Date().toISOString().slice(0, 10);
const period = () => `from=${today()}&to=${today()}`;
const lodgement = (stationId: string, bankAccountId: string) => ({
  id: randomUUID(),
  stationId,
  bankAccountId,
  amountKobo: '5000',
  reference: `New ${randomUUID().slice(0, 8)}`,
  lodgedOn: today(),
  tradingDays: [today()],
});

export const BANK_ROUTES: Record<string, RouteEntry> = {
  'GET /bank/accounts': checked(async (env) => [
    {
      what: 'GET /bank/accounts',
      response: await env.ownerA.get('/bank/accounts'),
      expect: 'success',
    },
  ]),

  'POST /bank/accounts': checked(async (env) => [
    {
      what: 'POST /bank/accounts in A',
      response: await env.ownerA.post('/bank/accounts', {
        bankName: 'Bank',
        name: `New ${randomUUID().slice(0, 8)}`,
      }),
      expect: 'success',
    },
  ]),

  'PATCH /bank/accounts/:id': checked(async (env, _, ofB) => [
    {
      what: "PATCH B's bank account",
      response: await env.ownerA.patch(`/bank/accounts/${ofB.accountId}`, { archived: true }),
      expect: 'not found',
    },
  ]),

  'GET /bank/lodgements': checked(async (env) => [
    {
      what: 'GET /bank/lodgements as owner',
      response: await env.ownerA.get(`/bank/lodgements?${period()}`),
      expect: 'success',
    },
    {
      what: 'GET /bank/lodgements as manager',
      response: await env.managerA.get(`/bank/lodgements?${period()}`),
      expect: 'success',
    },
    {
      what: "GET /bank/lodgements at B's station",
      response: await env.ownerA.get(`/bank/lodgements?${period()}&stationId=${env.b.stationId}`),
      expect: 'not found',
    },
  ]),

  'POST /bank/lodgements': checked(async (env, ofA, ofB) => [
    {
      what: 'POST /bank/lodgements in A',
      response: await env.ownerA.post(
        '/bank/lodgements',
        lodgement(env.a.stationId, ofA.accountId),
      ),
      expect: 'success',
    },
    {
      what: "POST /bank/lodgements at B's station",
      response: await env.ownerA.post(
        '/bank/lodgements',
        lodgement(env.b.stationId, ofA.accountId),
      ),
      expect: 'not found',
    },
    {
      what: "POST /bank/lodgements into B's account",
      response: await env.ownerA.post(
        '/bank/lodgements',
        lodgement(env.a.stationId, ofB.accountId),
      ),
      expect: 'not found',
    },
  ]),

  'POST /bank/lodgements/:id/reversal': checked(async (env, _, ofB) => [
    {
      what: "reversing B's lodgement",
      response: await env.ownerA.post(`/bank/lodgements/${ofB.lodgementId}/reversal`, {
        reason: 'Not mine',
      }),
      expect: 'not found',
    },
  ]),
};
