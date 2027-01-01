// ADM-09, ADR 0032: the Paystack and ZeptoMail settings in the console. These settings are the whole platform's, so
// this file has a database of its own: the other tests' payments and emails must not see them.
import { createHmac } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BillingOverview, ProviderSettings } from '@dip-ledger/contracts';
import { createKeysDatabase, KEYS_ROLE } from '@dip-ledger/db';
import {
  createTestDatabase,
  withClient,
  type AdminClient,
  type TestDatabase,
} from '@dip-ledger/db/testing';
import { BillingService } from '../../src/billing/billing.service.js';
import { MailService } from '../../src/mail/mail.service.js';
import { FORMER_FOR_MS, ProviderKeys, resealKeys } from '../../src/providers/provider-keys.js';
import { setPeriod, setPlatformDetails, useFakePaystack } from '../support/billing.js';
import { newAdmin, totp, type TestAdmin } from '../support/console.js';
import { FAKE_SECRET_KEY, FakePaystack } from '../support/fake-paystack.js';
import { FakeSmtp } from '../support/fake-smtp.js';
import { bootApp, createWorld, signIn, type World } from '../support/world.js';

const DAY = 86_400_000;
const TEST_KEY = 'sk_test_console_0001';
const LIVE_KEY = 'sk_live_console_9999';
const SIGNING = 'whsec_console_secret_77';

let database: TestDatabase;
let app: INestApplication;
let baseUrl: string;
let fake: FakePaystack;
let smtp: FakeSmtp;
let admin: TestAdmin;
let mail: MailService;
let billing: BillingService;

beforeAll(async () => {
  database = await createTestDatabase();
  process.env.DATABASE_URL = database.appUrl;
  process.env.DATABASE_CONSOLE_URL = database.consoleUrl;
  process.env.DATABASE_KEYS_URL = database.keysUrl;
  fake = await new FakePaystack().start();
  fake.secretKeys.set(TEST_KEY, 'test').set(LIVE_KEY, 'live');
  smtp = await new FakeSmtp().start();
  useFakePaystack(fake);
  process.env.ZEPTOMAIL_URL = smtp.url;
  await setPlatformDetails(database.adminUrl);
  ({ app, baseUrl } = await bootApp());
  mail = app.get(MailService);
  billing = app.get(BillingService);
  admin = await newAdmin(app, baseUrl);
});
afterAll(async () => {
  await app?.close();
  await fake?.stop();
  await smtp?.stop();
  await database?.drop();
});

const sql = <T extends object>(text: string, values: unknown[] = []) =>
  withClient(database.adminUrl, async (pg) => (await pg.query<T>(text, values)).rows);

beforeEach(async () => {
  vi.unstubAllEnvs();
  // Nothing set in the console. Only a superuser can take rows away, and no product code is one.
  await withClient(database.adminUrl, async (pg) => {
    await pg.query(`SET session_replication_role = replica`);
    await pg.query(`DELETE FROM provider_settings`);
  });
  app.get(ProviderKeys).forget();
  smtp.password = 'zepto-token-first';
  mail.sent.length = 0;
  mail.sentWith.length = 0;
  return () => vi.restoreAllMocks();
});

/** The password and a code that was not used yet. */
async function confirm() {
  await sql('UPDATE platform_admins SET last_code_hash = NULL, failed_sign_in_count = 0');
  return { password: admin.password, code: totp(admin.secret) };
}
const send = async (method: 'POST' | 'PUT', path: string, body: object) => {
  const response = await admin.api.request(method, `/platform/settings/providers${path}`, body);
  return { status: response.status, text: await response.text() };
};
const setPaystack = async (over: object = {}) =>
  send('PUT', '/paystack', {
    publicKey: 'pk_test_console',
    secretKey: TEST_KEY,
    signingSecret: '',
    confirm: await confirm(),
    ...over,
  });
const setEmail = async (over: object = {}) =>
  send('PUT', '/email', {
    host: 'smtp.zeptomail.com',
    port: 587,
    user: 'emailapikey',
    password: 'zepto-token-first',
    senderName: 'Dip Ledger',
    senderAddress: 'no-reply@example.com',
    replyTo: '',
    confirm: await confirm(),
    ...over,
  });
const read = async () =>
  (await (await admin.api.get('/platform/settings/providers')).json()) as ProviderSettings;
const age = (ms: number) =>
  sql(`UPDATE provider_settings SET created_at = created_at - $1 * interval '1 ms'`, [ms]).then(
    () => app.get(ProviderKeys).forget(),
  );
const ok = { status: 204, text: '' };

describe('ADM-09 who can change and who can see', () => {
  it('ADM-09 asks for the password and a new code, and changes nothing without them', async () => {
    for (const wrong of [{ password: 'not-the-password' }, { code: '000000' }]) {
      const { status, text } = await setPaystack({ confirm: { ...(await confirm()), ...wrong } });
      expect([status, JSON.parse(text)]).toMatchObject([403, { code: 'NOT_CONFIRMED' }]);
    }
    expect((await read()).paystack.source).toBe('environment');
    const code = await confirm();
    expect(await setPaystack({ confirm: code })).toEqual(ok);
    const again = await admin.api.request('PUT', '/platform/settings/providers/paystack', {
      publicKey: 'pk_test_console',
      secretKey: TEST_KEY,
      signingSecret: '',
      confirm: code,
    });
    expect([again.status, await again.json()]).toMatchObject([403, { code: 'CODE_USED' }]);
  });

  it('ADM-09 five wrong passwords lock the admin out, as at the sign-in', async () => {
    const wrong = { password: 'not-the-password', code: '000000' };
    expect(await setPaystack()).toEqual(ok);
    for (let n = 0; n < 5; n++)
      expect((await send('POST', '/paystack/back', { confirm: wrong })).status).toBe(403);
    const locked = await send('POST', '/paystack/back', { confirm: await confirm() });
    expect(JSON.parse(locked.text)).toMatchObject({ code: 'ACCOUNT_LOCKED' });
    await sql('UPDATE platform_admins SET locked_until = NULL');
  });

  it('ADM-09 the secret is in no page, answer, log or column that can be read', async () => {
    expect(await setPaystack({ signingSecret: SIGNING })).toEqual(ok);
    expect(await setEmail()).toEqual(ok);
    const refused = await setPaystack({ secretKey: `${TEST_KEY}!` });
    expect(refused.status).toBe(400);
    const shown = await read();
    expect(shown.paystack).toMatchObject({
      source: 'console',
      mode: 'test',
      publicKey: 'pk_test_console',
      signingLast4: 't_77',
      set: { by: admin.email, secretLast4: '0001' },
    });
    const everything = JSON.stringify([
      shown,
      refused.text,
      await (await admin.api.get('/platform/log')).json(),
      await sql('SELECT * FROM provider_settings'),
      await sql('SELECT * FROM platform_admin_log'),
      mail.sent,
    ]);
    for (const secret of [TEST_KEY, SIGNING, 'zepto-token-first'])
      expect(everything).not.toContain(secret);
  });

  it('ADM-09 PLT-02 three roles: none reads what another keeps', async () => {
    expect(await setPaystack()).toEqual(ok);
    const code = (client: AdminClient, text: string) =>
      client.query(text).then(
        ({ rowCount }) => rowCount,
        (error: { code: string }) => error.code,
      );
    await withClient(database.appUrl, async (role) => {
      expect(await code(role, 'SELECT mode FROM provider_settings')).toBe('42501');
      expect(await code(role, 'SELECT * FROM provider_status')).toBe('42501');
    });
    await withClient(database.consoleUrl, async (role) => {
      expect(await code(role, 'SELECT secret_last4 FROM provider_settings')).toBe(1);
      expect(await code(role, 'SELECT secret_encrypted FROM provider_settings')).toBe('42501');
      expect(await code(role, `UPDATE provider_settings SET mode = 'live'`)).toBe('42501');
      expect(await code(role, 'DELETE FROM provider_settings')).toBe('42501');
    });
    const tables = await sql<{ name: string }>(
      `SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'`,
    );
    await withClient(database.keysUrl, async (role) => {
      expect(await code(role, 'SELECT secret_encrypted FROM provider_settings')).toBe(1);
      expect(await code(role, `UPDATE provider_settings SET details = '{}'`)).toBe('42501');
      const open = [];
      for (const { name } of tables)
        if ((await code(role, `SELECT 1 FROM "${name}" LIMIT 1`)) !== '42501') open.push(name);
      expect(open.sort()).toEqual(['provider_settings', 'provider_status']);
      expect(KEYS_ROLE).toBe('app_keys');
    });
  });
});

describe('ADM-09 a wrong key never stops the business', () => {
  it('ADM-09 a key Paystack does not take, or no answer, leaves the one in use', async () => {
    expect(await setPaystack()).toEqual(ok);
    const wrong = await setPaystack({ secretKey: 'sk_test_unknown' });
    expect([wrong.status, JSON.parse(wrong.text)]).toMatchObject([502, { code: 'KEY_REFUSED' }]);
    vi.stubEnv('PAYSTACK_URL', 'http://127.0.0.1:1');
    expect(JSON.parse((await setPaystack()).text)).toMatchObject({ code: 'NO_ANSWER' });
    vi.unstubAllEnvs();
    expect(await send('POST', '/paystack/check', {})).toEqual(ok);
    expect(await sql('SELECT 1 FROM provider_settings')).toHaveLength(1);
  });

  it('ADM-09 both keys are of one mode', async () => {
    const { status, text } = await setPaystack({ publicKey: 'pk_live_console' });
    expect([status, JSON.parse(text)]).toMatchObject([400, { code: 'KEYS_DIFFER' }]);
  });

  it('ADM-09 another process uses the new key within a minute', async () => {
    const keys = createKeysDatabase(database.keysUrl);
    const other = new ProviderKeys(keys);
    expect((await other.paystack())?.secretKey).toBe(FAKE_SECRET_KEY);
    expect(await setPaystack()).toEqual(ok);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    expect((await other.paystack())?.secretKey).toBe(TEST_KEY);
    await keys.close();
  });

  it('ADM-09 goes back to the one before for 7 days: first the console’s, then the server’s', async () => {
    expect((await read()).paystack.before).toBeNull();
    expect(await setPaystack()).toEqual(ok);
    fake.secretKeys.set('sk_test_second', 'test');
    expect(await setPaystack({ secretKey: 'sk_test_second' })).toEqual(ok);
    expect((await read()).paystack.before?.text).toContain('ends in 0001');
    const back = async () => send('POST', '/paystack/back', { confirm: await confirm() });
    expect(await back()).toEqual(ok);
    expect((await app.get(ProviderKeys).paystack())?.secretKey).toBe(TEST_KEY);
    await age(FORMER_FOR_MS);
    expect((await read()).paystack.before).toBeNull();
    expect((await back()).status).toBe(409);
    await withClient(database.adminUrl, async (pg) => {
      await pg.query(`SET session_replication_role = replica`);
      await pg.query(`DELETE FROM provider_settings`);
    });
    expect(await setPaystack()).toEqual(ok);
    expect((await read()).paystack.before?.source).toBe('environment');
    expect(await back()).toEqual(ok);
    expect(await read()).toMatchObject({ paystack: { source: 'environment', mode: 'test' } });
    expect((await app.get(ProviderKeys).paystack())?.secretKey).toBe(FAKE_SECRET_KEY);
  });

  it('ADM-09 the encryption key can be changed without typing a secret again', async () => {
    expect(await setPaystack()).toEqual(ok);
    const old = process.env.PROVIDER_KEYS_ENCRYPTION_KEY!;
    const next = Buffer.alloc(32, 3).toString('base64');
    const keys = createKeysDatabase(database.keysUrl);
    const secret = async () => (await new ProviderKeys(keys).paystack())?.secretKey;
    vi.stubEnv('PROVIDER_KEYS_ENCRYPTION_KEY', `${next} ${old}`);
    expect(await secret()).toBe(TEST_KEY);
    expect(await resealKeys(keys)).toBe(1);
    vi.stubEnv('PROVIDER_KEYS_ENCRYPTION_KEY', next);
    expect(await secret()).toBe(TEST_KEY);
    vi.stubEnv('PROVIDER_KEYS_ENCRYPTION_KEY', old);
    expect(await secret()).toBeUndefined();
    await keys.close();
  });
});

describe('ADM-09 webhooks over a change', () => {
  const event = (reference = 'dl_unknown') =>
    JSON.stringify({ event: 'charge.success', data: { id: 1, reference, amount: 100 } });
  const post = async (body: string, headers: Record<string, string>) =>
    (
      await fetch(`${baseUrl}/billing/paystack/webhook`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body,
      })
    ).status;
  const legacy = (body: string, key: string) => ({
    'x-paystack-signature': createHmac('sha512', key).update(body).digest('hex'),
  });

  it('ADM-09 BIL-04 a former key signs for 7 days more, and the page shows the last webhook', async () => {
    fake.secretKeys.set('sk_test_second', 'test');
    expect(await setPaystack()).toEqual(ok);
    expect(await setPaystack({ secretKey: 'sk_test_second' })).toEqual(ok);
    expect(await post(event(), legacy(event(), 'sk_test_second'))).toBe(200);
    expect(await post(event(), legacy(event(), TEST_KEY))).toBe(200);
    expect(await post(event(), legacy(event(), 'sk_test_guess'))).toBe(401);
    // The environment's, in use until the first change.
    expect(await post(event(), FakePaystack.sign(event()))).toBe(200);
    expect((await read()).paystack.lastWebhookAt).not.toBeNull();
    await age(FORMER_FOR_MS);
    expect(await post(event(), legacy(event(), 'sk_test_second'))).toBe(200);
    expect(await post(event(), legacy(event(), TEST_KEY))).toBe(401);
    expect(await post(event(), FakePaystack.sign(event()))).toBe(401);
  });

  it('ADM-09 a signing secret set in the console counts, and stays when only the key changes', async () => {
    expect(await setPaystack({ signingSecret: SIGNING })).toEqual(ok);
    expect(await setPaystack()).toEqual(ok);
    await age(FORMER_FOR_MS);
    expect((await read()).paystack.signingLast4).toBe('t_77');
    expect(await post(event(), FakePaystack.sign(event(), SIGNING))).toBe(200);
    expect(await post(event(), legacy(event(), TEST_KEY))).toBe(401);
  });
});

describe('ADM-09 test and live never mix', () => {
  let world: World;
  const overview = async () =>
    (await (
      await (await signIn(baseUrl, world.owner.email, world.tenantId)).get('/billing')
    ).json()) as BillingOverview;
  const payments = () =>
    sql<{ reference: string; status: string; mode: string }>(
      'SELECT reference, status, mode FROM billing_payments WHERE tenant_id = $1 ORDER BY started_at',
      [world.tenantId],
    );
  const choose = async () =>
    (await signIn(baseUrl, world.owner.email, world.tenantId)).post('/billing/plan', {
      planKey: 'starter',
      interval: 'monthly',
      method: 'card',
    });
  const goLive = async () => {
    vi.stubEnv('APP_ENVIRONMENT', 'production');
    expect(
      await setPaystack({ publicKey: 'pk_live_x', secretKey: LIVE_KEY, word: 'LIVE' }),
    ).toEqual(ok);
  };
  beforeEach(async () => {
    world = await createWorld(database.adminUrl, { status: 'trialing' });
    fake.charges.length = 0;
  });

  it('ADM-09 a live key needs production and the word LIVE', async () => {
    const live = { publicKey: 'pk_live_x', secretKey: LIVE_KEY };
    const code = async (over: object) => {
      const { text } = await setPaystack({ ...live, ...over });
      return text && (JSON.parse(text) as { code: string }).code;
    };
    expect(await code({ word: 'LIVE' })).toBe('LIVE_REFUSED');
    vi.stubEnv('APP_ENVIRONMENT', 'production');
    expect(await code({})).toBe('WORD_NEEDED');
    expect(await code({ word: 'live' })).toBe('WORD_NEEDED');
    expect(await code({ word: 'LIVE' })).toBe('');
    expect((await read()).paystack.mode).toBe('live');
    // A copy of production's database on another server charges nobody.
    vi.stubEnv('APP_ENVIRONMENT', 'staging');
    expect(await app.get(ProviderKeys).paystack()).toBeNull();
    expect((await overview()).ready).toBe(false);
  });

  it('ADM-09 a card saved in test mode is not there in live mode, and no renewal uses it', async () => {
    expect((await choose()).status).toBe(200);
    const [first] = await payments();
    expect(first).toMatchObject({ mode: 'test' });
    fake.finish(first!.reference, 'success');
    await billing.run(world.tenantId);
    expect((await overview()).paymentMethod).toMatchObject({ last4: '4081' });
    const saved = await sql('SELECT mode FROM billing_authorizations WHERE tenant_id = $1', [
      world.tenantId,
    ]);
    expect(saved).toEqual([{ mode: 'test' }]);

    await goLive();
    expect((await overview()).paymentMethod).toBeNull();
    const now = Date.now();
    await setPeriod(database.adminUrl, world.tenantId, {
      startsAt: new Date(now - 31 * DAY),
      endsAt: new Date(now - DAY),
    });
    await billing.run(world.tenantId);
    expect(fake.charges).toEqual([]);
    expect(await payments()).toHaveLength(1);
  });

  it('ADM-09 a test payment still open at the switch pays for nothing, whoever says it went through', async () => {
    expect((await choose()).status).toBe(200);
    const [open] = await payments();
    await goLive();
    fake.finish(open!.reference, 'success');
    const body = JSON.stringify(fake.event('charge.success', open!.reference));
    // Signed with the key of before the change, which still counts.
    const response = await fetch(`${baseUrl}/billing/paystack/webhook`, {
      method: 'POST',
      headers: FakePaystack.sign(body),
      body,
    });
    expect(response.status).toBe(200);
    await billing.run(world.tenantId);
    expect(await payments()).toMatchObject([{ status: 'failed' }]);
    expect((await overview()).status).toBe('trialing');
    expect((await overview()).invoices).toEqual([]);
  });

  it('ADM-09 a test key cannot say that a live payment went through', async () => {
    await goLive();
    expect((await choose()).status).toBe(200);
    const [open] = await payments();
    expect(open).toMatchObject({ mode: 'live', status: 'started' });
    fake.finish(open!.reference, 'success');
    const body = JSON.stringify(fake.event('charge.success', open!.reference));
    await fetch(`${baseUrl}/billing/paystack/webhook`, {
      method: 'POST',
      headers: FakePaystack.sign(body),
      body,
    });
    expect(await payments()).toMatchObject([{ status: 'started' }]);
    // Asked with the live key, Paystack says it itself.
    await billing.run(world.tenantId);
    expect(await payments()).toMatchObject([{ status: 'succeeded' }]);
  });

  it('ADM-09 BIL-03 without any key the page says so, and nothing is charged', async () => {
    vi.stubEnv('PAYSTACK_SECRET_KEY', '');
    expect((await overview()).ready).toBe(false);
    expect((await choose()).status).toBe(409);
    await billing.run(world.tenantId);
    expect(await payments()).toEqual([]);
  });
});

describe('ADM-09 email', () => {
  it('ADM-09 takes ZeptoMail’s servers only', async () => {
    expect((await setEmail({ host: 'mail.example.com' })).status).toBe(400);
  });

  it('ADM-09 a wrong password changes nothing; a right one is used, and every admin is told the old way', async () => {
    const wrong = await setEmail({ password: 'not-the-token' });
    expect([wrong.status, JSON.parse(wrong.text)]).toMatchObject([502, { code: 'MAIL_REFUSED' }]);
    expect(mail.sent).toEqual([]);

    const second = await newAdmin(app, baseUrl);
    expect(await setEmail()).toEqual(ok);
    expect(mail.sent.map(({ to }) => to).sort()).toEqual([admin.email, second.email].sort());
    expect(new Set(mail.sentWith)).toEqual(new Set(['environment']));
    expect(mail.sent[0]!.subject).toContain('Email (ZeptoMail)');

    // The next change is told through the settings of this one. Its password stays when none is typed.
    const [first] = await sql<{ id: string }>('SELECT id FROM provider_settings');
    mail.sentWith.length = 0;
    expect(await setEmail({ password: '', senderName: 'Dip Ledger Nigeria' })).toEqual(ok);
    expect(new Set(mail.sentWith)).toEqual(new Set([first!.id]));
    expect((await read()).email).toMatchObject({
      senderName: 'Dip Ledger Nigeria',
      set: { secretLast4: 'irst' },
    });
    await sql('UPDATE platform_admins SET deactivated_at = now() WHERE email = $1', [second.email]);
  });

  it('ADM-09 the test email goes to the admin who asks, and the page shows what failed', async () => {
    expect(await setEmail({ replyTo: 'help@example.com' })).toEqual(ok);
    vi.stubEnv('MAIL_CAPTURE', 'false');
    smtp.mails.length = 0;
    expect(await send('POST', '/email/test', { to: 'somebody@example.com' })).toEqual(ok);
    expect(smtp.mails).toHaveLength(1);
    expect(smtp.mails[0]!.text).toContain(`To: ${admin.email}`);
    expect(smtp.mails[0]!.text).toContain('From: Dip Ledger <no-reply@example.com>');
    expect(smtp.mails[0]!.text).toContain('Reply-To: help@example.com');

    smtp.password = 'changed-at-zeptomail';
    const failed = await send('POST', '/email/test', {});
    expect([failed.status, JSON.parse(failed.text)]).toMatchObject([502, { code: 'EMAIL_FAILED' }]);
    expect((await read()).email.lastFailure?.text).toBe(
      'The mail server refused the user name or the password (535).',
    );
  });
});
