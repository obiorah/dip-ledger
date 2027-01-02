// ONB-01, ONB-02, BR-SUB-01: a business signs itself up.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { LEGAL_VERSIONS } from '@dip-ledger/domain';
import { NON_TENANT_TABLES } from '@dip-ledger/db';
import { withClient } from '@dip-ledger/db/testing';
import type { MailMessage } from '../../src/mail/mail.service.js';
import { bootApp, client, createWorld, signIn, type ApiClient } from '../support/world.js';

const { adminUrl, appUrl } = inject('testDatabase');
let app: INestApplication;
let baseUrl: string;
let mail: MailMessage[];
let web: ApiClient;

beforeAll(async () => {
  ({ app, baseUrl, mail } = await bootApp());
  web = client(baseUrl);
});
afterAll(() => app?.close());

const address = () => `new-${randomUUID().slice(0, 8)}@example.com`;
const form = (email: string) => ({
  name: 'Amaka Obi',
  email,
  phone: '+234 803 123 4567',
  password: 'a-long-password',
  businessName: 'Obi Fuels Ltd',
  stationCount: 2,
  accepted: LEGAL_VERSIONS,
});
const codeFor = (email: string) => {
  const message = mail.filter((each) => each.to === email).at(-1);
  return /\b(\d{6})\b/.exec(message?.text ?? '')![1]!;
};
const wrong = (code: string) => (code === '000000' ? '000001' : '000000');
const query = <T extends object>(text: string, params: unknown[] = []) =>
  withClient(adminUrl, async (c) => (await c.query<T>(text, params)).rows);
const json = <T>(response: Response) => response.json() as Promise<T>;

async function start(email: string): Promise<string> {
  const response = await web.post('/sign-up', form(email));
  expect(response.status).toBe(202);
  return (await json<{ signUpId: string }>(response)).signUpId;
}
async function signUp(email: string): Promise<{ tenantId: string; existingAccount: boolean }> {
  const signUpId = await start(email);
  const response = await web.post('/sign-up/verify', { signUpId, code: codeFor(email) });
  expect(response.status).toBe(201);
  return json(response);
}
/** Lets another code be sent: the codes sent so far are an hour old. */
const waitAnHour = (email: string) =>
  query(`UPDATE signup_codes SET sent_at = sent_at - interval '61 minutes' WHERE email = $1`, [
    email,
  ]);

describe('the emailed code', () => {
  it('ONB-01 ten requests for a code at the same moment send one code and never fail', async () => {
    const email = address();
    const started = await Promise.all(
      Array.from({ length: 10 }, () => client(baseUrl).post('/sign-up', form(email))),
    );
    expect(started.map((answer) => answer.status).sort()).toEqual([202, ...Array(9).fill(429)]);
    const { signUpId } = await json<{ signUpId: string }>(
      started.find((answer) => answer.status === 202)!,
    );
    await waitAnHour(email);
    const again = await Promise.all(
      Array.from({ length: 10 }, () => client(baseUrl).post('/sign-up/resend', { signUpId })),
    );
    expect(again.filter((answer) => answer.status >= 500)).toEqual([]);
    expect(again.filter((answer) => answer.ok)).toHaveLength(1);
    expect(mail.filter((each) => each.to === email)).toHaveLength(2);
    expect((await web.post('/sign-up/verify', { signUpId, code: codeFor(email) })).status).toBe(
      201,
    );
  });

  it('ONB-01 makes no account and no business before the code is right', async () => {
    const email = address();
    const signUpId = await start(email);
    expect(await query('SELECT 1 FROM users WHERE email = $1', [email])).toEqual([]);
    const code = codeFor(email);
    const refused = await web.post('/sign-up/verify', { signUpId, code: wrong(code) });
    expect(refused.status).toBe(400);
    expect(await json(refused)).toMatchObject({ code: 'CODE_WRONG' });
    expect(await query('SELECT 1 FROM users WHERE email = $1', [email])).toEqual([]);

    expect((await web.post('/sign-up/verify', { signUpId, code })).status).toBe(201);
    expect(
      await query('SELECT name, phone, email_verified FROM users WHERE email = $1', [email]),
    ).toEqual([{ name: 'Amaka Obi', phone: '+2348031234567', email_verified: true }]);
  });

  it('ONB-01 stores the code and the password only as hashes, and forgets the password once used', async () => {
    const email = address();
    const signUpId = await start(email);
    const code = codeFor(email);
    const [row] = await query<object>('SELECT * FROM signups WHERE id = $1', [signUpId]);
    expect(JSON.stringify(row)).not.toContain(code);
    expect(JSON.stringify(row)).not.toContain('a-long-password');
    await web.post('/sign-up/verify', { signUpId, code });
    expect(await query('SELECT password_hash FROM signups WHERE id = $1', [signUpId])).toEqual([
      { password_hash: null },
    ]);
  });

  it('ONB-01 refuses an expired code, and the right code after five wrong tries', async () => {
    const email = address();
    const signUpId = await start(email);
    const code = codeFor(email);
    for (let i = 0; i < 5; i++) await web.post('/sign-up/verify', { signUpId, code: wrong(code) });
    const spent = await web.post('/sign-up/verify', { signUpId, code });
    expect([spent.status, await json(spent)]).toMatchObject([400, { code: 'CODE_SPENT' }]);

    await waitAnHour(email);
    expect((await web.post('/sign-up/resend', { signUpId })).status).toBe(202);
    await query(`UPDATE signups SET code_expires_at = now() WHERE id = $1`, [signUpId]);
    const late = await web.post('/sign-up/verify', { signUpId, code: codeFor(email) });
    expect([late.status, await json(late)]).toMatchObject([400, { code: 'CODE_SPENT' }]);
  });

  it('ONB-01 a try counts even when several are sent together', async () => {
    const email = address();
    const signUpId = await start(email);
    const code = wrong(codeFor(email));
    const answers = await Promise.all(
      Array.from({ length: 9 }, () => web.post('/sign-up/verify', { signUpId, code })),
    );
    const codes = await Promise.all(answers.map((each) => json<{ code: string }>(each)));
    expect(codes.filter((each) => each.code === 'CODE_WRONG')).toHaveLength(5);
  });

  it('ONB-01 a new code replaces the old one', async () => {
    const email = address();
    const signUpId = await start(email);
    const first = codeFor(email);
    await waitAnHour(email);
    await web.post('/sign-up/resend', { signUpId });
    const second = codeFor(email);
    if (first !== second)
      expect((await web.post('/sign-up/verify', { signUpId, code: first })).status).toBe(400);
    expect((await web.post('/sign-up/verify', { signUpId, code: second })).status).toBe(201);
  });

  it('ONB-01 sends one code a minute and five an hour to an address, whatever the sign-up', async () => {
    const email = address();
    const signUpId = await start(email);
    expect((await web.post('/sign-up/resend', { signUpId })).status).toBe(429);
    expect((await web.post('/sign-up', form(email.toUpperCase()))).status).toBe(429);
    for (let i = 0; i < 4; i++) {
      await query(
        `UPDATE signup_codes SET sent_at = sent_at - interval '2 minutes' WHERE email = $1`,
        [email],
      );
      expect((await web.post('/sign-up/resend', { signUpId })).status).toBe(202);
    }
    await query(
      `UPDATE signup_codes SET sent_at = sent_at - interval '2 minutes' WHERE email = $1`,
      [email],
    );
    expect((await web.post('/sign-up/resend', { signUpId })).status).toBe(429);
    expect(mail.filter((each) => each.to === email)).toHaveLength(5);
  });

  it('ONB-01 answers and mails the same whether or not the address has an account', async () => {
    const world = await createWorld(adminUrl);
    const unknown = address();
    const answers = [];
    for (const email of [world.owner.email, unknown]) {
      const response = await web.post('/sign-up', form(email));
      answers.push([response.status, Object.keys(await json<object>(response)).sort()]);
    }
    expect(answers[0]).toEqual(answers[1]);
    const texts = [world.owner.email.toLowerCase(), unknown].map((email) =>
      mail
        .filter((each) => each.to === email)
        .map((each) => [each.subject, each.text.replace(/\d{6}/, 'CODE')]),
    );
    expect(texts[0]).toHaveLength(1);
    expect(texts[0]).toEqual(texts[1]);
  });
});

describe('the new business', () => {
  it('ONB-02 BR-SUB-01 is on a 30-day trial of Growth with up to 3 stations', async () => {
    const email = address();
    const { tenantId } = await signUp(email);
    const api = client(baseUrl);
    await api.post('/auth/sign-in/email', { email, password: 'a-long-password' });
    await api.post('/auth/organization/set-active', { organizationId: tenantId });
    expect(await json(await api.get('/entitlements'))).toMatchObject({
      plan: { key: 'growth' },
      status: 'trialing',
      features: { 'forecourt.shifts': true, 'mart.pos': true },
      limits: { stations: '3' },
    });
    const [trial] = await query<{ days: number }>(
      `SELECT round(extract(epoch FROM trial_ends_at - now()) / 86400)::int AS days
         FROM subscriptions WHERE tenant_id = $1`,
      [tenantId],
    );
    expect(trial?.days).toBe(30);
    const station = (n: number) =>
      api.post('/stations', {
        name: `Station ${n}`,
        code: `S${n}`,
        address: '1 Test Road',
        state: 'Lagos',
        lga: 'Ikeja',
      });
    for (const n of [1, 2, 3]) expect((await station(n)).status).toBe(201);
    const fourth = await station(4);
    expect([fourth.status, await json(fourth)]).toMatchObject([
      403,
      { code: 'PLAN_LIMIT_REACHED', message: expect.stringContaining('trial') as string },
    ]);
    // On the paid plan itself the stations are unlimited.
    await query(
      `UPDATE subscriptions SET status = 'active', billing_interval = 'monthly' WHERE tenant_id = $1`,
      [tenantId],
    );
    expect((await station(4)).status).toBe(201);
  });

  it('ONB-02 starts with every preset a seeded business gets', async () => {
    const { tenantId } = await signUp(address());
    // The seed makes a business as app_user with one INSERT INTO tenants; its presets come with the row.
    const seeded = randomUUID();
    await withClient(appUrl, async (c) => {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [seeded]);
      await c.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Seeded')`, [seeded]);
      await c.query('COMMIT');
    });
    const tables = (
      await query<{ name: string }>(
        `SELECT table_name AS name FROM information_schema.columns
          WHERE table_schema = 'public' AND column_name = 'tenant_id' ORDER BY 1`,
      )
    )
      .map((row) => row.name)
      .filter((name) => !NON_TENANT_TABLES.has(name));
    const rowsOf = async (tenant: string, table: string) =>
      (
        await query<{ row: Record<string, unknown> }>(
          `SELECT to_jsonb(t) - 'id' - 'tenant_id' - 'created_at' - 'updated_at' AS row
             FROM "${table}" t WHERE tenant_id = $1`,
          [tenant],
        )
      )
        .map(({ row }) => JSON.stringify(row))
        .sort();
    const filled: string[] = [];
    for (const table of tables) {
      const expected = await rowsOf(seeded, table);
      if (expected.length === 0) continue;
      filled.push(table);
      expect([table, await rowsOf(tenantId, table)]).toEqual([table, expected]);
    }
    expect(filled).toEqual(expect.arrayContaining(['expense_categories', 'products']));
  });

  it('ONB-02 is made once, however often the code is sent', async () => {
    const email = address();
    const signUpId = await start(email);
    const code = codeFor(email);
    const answers = await Promise.all(
      Array.from({ length: 4 }, () => web.post('/sign-up/verify', { signUpId, code })),
    );
    expect(answers.map((each) => each.status).sort()).toEqual([201, 400, 400, 400]);
    expect(
      await query(
        `SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`,
        [email],
      ),
    ).toHaveLength(1);
  });

  it('ONB-02 PLT-08 someone with an account gets a second business and keeps their password', async () => {
    const world = await createWorld(adminUrl);
    const email = world.owner.email.toLowerCase();
    await query('UPDATE users SET email = $1 WHERE id = $2', [email, world.owner.userId]);
    const done = await signUp(email);
    expect(done.existingAccount).toBe(true);
    const other = await client(baseUrl).post('/auth/sign-in/email', {
      email,
      password: 'a-long-password',
    });
    expect(other.status).toBe(401);
    const api = await signIn(baseUrl, email, done.tenantId);
    const me = await json<{ businesses: { id: string }[]; roles: unknown }>(await api.get('/me'));
    expect(me.businesses.map((each) => each.id).sort()).toEqual(
      [world.tenantId, done.tenantId].sort(),
    );
    expect(me.roles).toEqual([{ role: 'owner', stationId: null }]);
  });

  it('ONB-02 PLT-11 the sign-up is the first entry of its audit log', async () => {
    const { tenantId } = await signUp(address());
    expect(await query('SELECT action FROM audit_log WHERE tenant_id = $1', [tenantId])).toEqual([
      { action: 'tenant.sign_up' },
    ]);
  });

  it('NFR-08 records which version of each text was accepted, by whom and when', async () => {
    const email = address();
    const before = Date.now();
    const signUpId = await start(email);
    const done = await json<{ tenantId: string }>(
      await web.post('/sign-up/verify', { signUpId, code: codeFor(email) }),
    );
    const kept = await query<{ document: string; version: string; email: string; at: Date }>(
      `SELECT document, version, email, accepted_at AS at
         FROM legal_acceptances a JOIN users u ON u.id = a.user_id
        WHERE tenant_id = $1 ORDER BY document`,
      [done.tenantId],
    );
    expect(kept.map(({ document, version, email: by }) => ({ document, version, by }))).toEqual(
      (['privacy', 'processing', 'terms'] as const).map((document) => ({
        document,
        version: LEGAL_VERSIONS[document],
        by: email,
      })),
    );
    for (const { at } of kept) expect(at.getTime()).toBeGreaterThanOrEqual(before - 5_000);
  });

  it('NFR-08 takes no sign-up without the yes, nor for texts that have changed', async () => {
    const without = { ...form(address()), accepted: undefined };
    expect((await web.post('/sign-up', without)).status).toBe(400);
    const old = { ...LEGAL_VERSIONS, terms: '2026-01-01' };
    const refused = await web.post('/sign-up', { ...form(address()), accepted: old });
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({ code: 'TERMS_CHANGED' });
  });

  it('NFR-08 sends a phone to the texts on the web, and nowhere else', async () => {
    const go = (path: string) => fetch(new URL(path, baseUrl), { redirect: 'manual' });
    const sent = await go('/legal/privacy');
    expect(sent.status).toBe(302);
    expect(sent.headers.get('location')).toBe(
      new URL('/legal/privacy', process.env.APP_URL).toString(),
    );
    expect((await go('/legal/other')).status).toBe(404);
  });

  it('ONB-01 refuses a form with something missing, and says what', async () => {
    const response = await web.post('/sign-up', { ...form(address()), phone: 'call me' });
    expect([response.status, await json(response)]).toMatchObject([
      400,
      { issues: [{ path: 'phone' }] },
    ]);
  });
});
