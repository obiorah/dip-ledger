// ADM-01, NFR-09, ADR 0031: who gets into the platform console, and how.
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { withClient } from '@dip-ledger/db/testing';
import { removeAdmin, resetAdmin, addAdmin } from '../../src/platform/admin-accounts.js';
import { bootApp, client, createWorld, PASSWORD, signIn } from '../support/world.js';
import { consoleClient, consoleOf, newAdmin, totp, type TestAdmin } from '../support/console.js';

const { adminUrl } = inject('testDatabase');
let app: INestApplication;
let baseUrl: string;
let admin: TestAdmin;

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  admin = await newAdmin(app, baseUrl);
});
afterAll(() => app?.close());

const query = <T>(text: string, values: unknown[]) =>
  withClient(adminUrl, async (pg) => (await pg.query(text, values)).rows as T[]);
/** The next code: the one of now was used to set up, and each works once. */
const nextCode = (secret: string) => totp(secret, Date.now() + 30_000);
const auth = (api: { post: TestAdmin['api']['post'] }, path: string, body: object) =>
  api.post(`/platform/auth${path}`, body);

describe('ADM-01 signing in', () => {
  it('ADM-01 a password alone opens nothing but the set-up of the code app', async () => {
    const email = `new-${Date.now()}@example.com`;
    const password = await addAdmin(consoleOf(app), { email, name: 'New Admin' });
    const api = consoleClient(baseUrl);
    const signedIn = await auth(api, '/sign-in/email', { email, password });
    expect(await signedIn.json()).toEqual({ next: 'set_up' });
    expect(await (await api.get('/platform/me')).json()).toMatchObject({ email, ready: false });
    for (const path of ['/platform/tenants', '/platform/licences', '/platform/settings'])
      expect((await api.get(path)).status).toBe(403);
    const change = { currentPassword: password, newPassword: 'another-long-password' };
    expect((await auth(api, '/change-password', change)).status).toBe(403);

    // Somebody else who has the password is put out once the real admin sets up their app.
    const thief = consoleClient(baseUrl);
    await auth(thief, '/sign-in/email', { email, password });
    const setUp = (await (await auth(api, '/two-factor/enable', { password })).json()) as {
      totpURI: string;
      backupCodes: string[];
    };
    expect(setUp.backupCodes).toHaveLength(10);
    const secret = new URL(setUp.totpURI).searchParams.get('secret')!;
    expect((await auth(api, '/two-factor/verify-totp', { code: '000000' })).status).toBe(401);
    expect((await api.get('/platform/tenants')).status).toBe(403);
    expect((await auth(api, '/two-factor/verify-totp', { code: totp(secret) })).status).toBe(200);
    expect((await api.get('/platform/tenants')).status).toBe(200);
    expect((await thief.get('/platform/me')).status).toBe(401);
  });

  it('ADM-01 NFR-09 asks for the code every time, and takes each code once', async () => {
    const api = consoleClient(baseUrl);
    const { email, password, secret } = admin;
    const first = await auth(api, '/sign-in/email', { email, password });
    expect(await first.json()).toEqual({ next: 'code' });
    expect((await api.get('/platform/me')).status).toBe(401);
    const code = nextCode(secret);
    // `trustDevice` would skip the code for 30 days; it is not passed on.
    const verified = await auth(api, '/two-factor/verify-totp', { code, trustDevice: true });
    expect(verified.status).toBe(200);
    expect(await verified.text()).not.toMatch(/token/i);
    expect([...api.cookies.keys()].filter((name) => name.includes('trust'))).toEqual([]);
    expect((await api.get('/platform/tenants')).status).toBe(200);

    const watcher = consoleClient(baseUrl);
    await auth(watcher, '/sign-in/email', { email, password });
    const again = await auth(watcher, '/two-factor/verify-totp', { code });
    expect([again.status, await again.json()]).toMatchObject([401, { code: 'CODE_USED' }]);
    expect((await watcher.get('/platform/me')).status).toBe(401);
  });

  it('ADM-01 a recovery code signs in once, and its use is logged', async () => {
    const [code] = admin.backupCodes;
    const enter = async () => {
      const api = consoleClient(baseUrl);
      await auth(api, '/sign-in/email', { email: admin.email, password: admin.password });
      return (await auth(api, '/two-factor/verify-backup-code', { code })).status;
    };
    expect(await enter()).toBe(200);
    expect(await enter()).not.toBe(200);
    const logged = await query(
      `SELECT action FROM platform_admin_log WHERE admin_email = $1 AND action = 'admin.sign_in_with_recovery_code'`,
      [admin.email],
    );
    expect(logged).toHaveLength(1);
  });

  it('ADM-01 locks after five wrong passwords, and says the same for an address nobody has', async () => {
    const email = `locked-${Date.now()}@example.com`;
    const password = await addAdmin(consoleOf(app), { email, name: 'Locked' });
    const api = consoleClient(baseUrl);
    const wrong = async (address: string) => {
      const answer = await auth(api, '/sign-in/email', {
        email: address,
        password: 'wrong-one-12',
      });
      return [answer.status, await answer.text()];
    };
    expect(await wrong(email)).toEqual(await wrong('nobody-at-all@example.com'));
    for (let n = 0; n < 4; n += 1) await wrong(email);
    const locked = await auth(api, '/sign-in/email', { email, password });
    expect([locked.status, await locked.json()]).toMatchObject([403, { code: 'ACCOUNT_LOCKED' }]);
  });

  it('ADM-01 nobody can sign up, turn the code off or reach anything else of Better Auth', async () => {
    const body = { email: 'x@example.com', password: 'a-long-password', name: 'X' };
    for (const path of [
      '/sign-up/email',
      '/two-factor/disable',
      '/two-factor/view-backup-codes',
      '/two-factor/get-totp-uri',
      '/request-password-reset',
      '/update-user',
      '/change-email',
    ])
      expect([path, (await auth(admin.api, path, body)).status]).toEqual([path, 404]);
    expect(await query(`SELECT 1 FROM platform_admins WHERE email = $1`, [body.email])).toEqual([]);
  });
});

describe('ADM-01 platform admins are not tenant users', () => {
  it('ADM-01 a business owner’s session opens nothing of the console, nor the other way round', async () => {
    const world = await createWorld(adminUrl);
    const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
    for (const origin of [process.env.ADMIN_URL!, process.env.APP_URL!]) {
      const answer = await owner.request('GET', '/platform/tenants', undefined, { origin });
      expect([401, 403]).toContain(answer.status);
    }
    const asOwner = { email: world.owner.email, password: PASSWORD };
    expect((await auth(consoleClient(baseUrl), '/sign-in/email', asOwner)).status).toBe(401);
    expect((await admin.api.get('/stations')).status).toBe(401);
    const asAdmin = { email: admin.email, password: admin.password };
    expect((await client(baseUrl).post('/auth/sign-in/email', asAdmin)).status).toBe(401);
  });

  it('ADM-01 a page of the app cannot use the console’s cookie', async () => {
    const answer = await admin.api.request('GET', '/platform/tenants', undefined, {
      origin: process.env.APP_URL!,
    });
    expect([answer.status, await answer.json()]).toMatchObject([403, { code: 'WRONG_ORIGIN' }]);
  });

  it('ADM-01 the command puts an admin out at once, and a reset takes the code app away', async () => {
    const other = await newAdmin(app, baseUrl);
    await removeAdmin(consoleOf(app), other.email);
    expect((await other.api.get('/platform/tenants')).status).toBe(401);
    const back = consoleClient(baseUrl);
    const { email } = other;
    await auth(back, '/sign-in/email', { email, password: other.password });
    expect((await back.get('/platform/me')).status).toBe(401);

    const password = await resetAdmin(consoleOf(app), email);
    const fresh = consoleClient(baseUrl);
    const old = await auth(fresh, '/sign-in/email', { email, password: other.password });
    expect(old.status).toBe(401);
    const signedIn = await auth(fresh, '/sign-in/email', { email, password });
    expect(await signedIn.json()).toEqual({ next: 'set_up' });
    const log = await query<{ action: string }>(
      `SELECT l.action FROM platform_admin_log l JOIN platform_admins a ON a.id = l.entity_id::uuid
        WHERE a.email = $1 AND l.entity_type = 'platform_admin' AND l.admin_id IS NULL ORDER BY l.seq`,
      [email],
    );
    expect(log.map(({ action }) => action)).toEqual(['admin.add', 'admin.remove', 'admin.reset']);
  });

  it('ADM-01 a session ends after 12 hours, however busy it was', async () => {
    const other = await newAdmin(app, baseUrl);
    await query(
      `UPDATE platform_admin_sessions s SET created_at = now() - interval '12 hours 1 minute'
         FROM platform_admins a WHERE a.id = s.user_id AND a.email = $1`,
      [other.email],
    );
    expect((await other.api.get('/platform/tenants')).status).toBe(401);
  });
});
