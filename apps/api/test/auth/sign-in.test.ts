// PLT-03 web sign-in (password, email code, lockout); PLT-08 / ROLE-06 several businesses per person.
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { LEGAL_VERSIONS } from '@dip-ledger/domain';
import { withClient } from '@dip-ledger/db/testing';
import type { MailMessage } from '../../src/mail/mail.service.js';
import {
  bootApp,
  client,
  createWorld,
  deviceClient,
  PASSWORD,
  signIn,
  type World,
} from '../support/world.js';

let app: INestApplication;
let baseUrl: string;
let mail: MailMessage[];
let adminUrl: string;
let world: World;

beforeAll(async () => {
  ({ app, baseUrl, mail } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
  world = await createWorld(adminUrl, { label: 'signin' });
});

afterAll(() => app?.close());

const mailTo = (email: string) => mail.filter((message) => message.to === email);

describe('PLT-03 email sign-in', () => {
  it('PLT-03 signs in with email and password and returns the session', async () => {
    const api = client(baseUrl);
    const response = await api.post('/auth/sign-in/email', {
      email: world.manager.email,
      password: PASSWORD,
    });
    expect(response.status).toBe(200);
    const session = await (await api.get('/auth/get-session')).json();
    expect(session.user.email).toBe(world.manager.email);
  });

  it('PLT-03 refuses sign-up: people join only by invitation', async () => {
    const response = await client(baseUrl).post('/auth/sign-up/email', {
      email: 'walk-in@example.com',
      password: PASSWORD,
      name: 'Walk In',
    });
    expect(response.status).toBe(404);
  });

  it('PLT-03 signs in with a 6-digit code sent by email', async () => {
    const api = client(baseUrl);
    const sent = await api.post('/auth/email-otp/send-verification-otp', {
      email: world.owner.email,
      type: 'sign-in',
    });
    expect(sent.status).toBe(200);
    const message = mailTo(world.owner.email).at(-1);
    const code = /\b(\d{6})\b/.exec(message?.text ?? '')?.[1];
    expect(code).toMatch(/^\d{6}$/);
    expect(message?.text).toContain('10 minutes');
    const response = await api.post('/auth/sign-in/email-otp', {
      email: world.owner.email,
      otp: code,
    });
    expect(response.status).toBe(200);
    expect((await api.get('/me')).status).toBe(200);
  });

  it.each([
    ['/auth/email-otp/send-verification-otp', { type: 'sign-in' }],
    ['/auth/forget-password/email-otp', {}],
  ])('PLT-03 ten requests for a code at the same moment never fail: %s', async (path, extra) => {
    const { email } = (await createWorld(adminUrl, { label: 'codes-at-once' })).manager;
    const answers = await Promise.all(
      Array.from({ length: 10 }, () => client(baseUrl).post(path, { email, ...extra })),
    );
    // Five codes an hour go to one address; the others are told so.
    expect(answers.map((answer) => answer.status).sort()).toEqual([
      ...Array<number>(5).fill(200),
      ...Array<number>(5).fill(429),
    ]);
    expect(mailTo(email)).toHaveLength(5);
  });

  it('PLT-03 a code sent by email is refused after 10 minutes', async () => {
    const api = client(baseUrl);
    const email = world.attendant.email;
    await api.post('/auth/email-otp/send-verification-otp', { email, type: 'sign-in' });
    const code = /\b(\d{6})\b/.exec(mailTo(email).at(-1)!.text)![1];
    const [kept] = await withClient(adminUrl, async (admin) => {
      const result = await admin.query<{ seconds: number }>(
        `UPDATE verifications v SET expires_at = now() - interval '1 second'
           FROM verifications old WHERE old.id = v.id AND v.identifier LIKE '%' || $1
         RETURNING extract(epoch FROM old.expires_at - now())::int AS seconds`,
        [email],
      );
      return result.rows;
    });
    expect(kept!.seconds).toBeGreaterThan(9 * 60);
    expect(kept!.seconds).toBeLessThanOrEqual(10 * 60);
    const late = await api.post('/auth/sign-in/email-otp', { email, otp: code });
    expect([late.status, (await late.json()).code]).toEqual([400, 'OTP_EXPIRED']);
    expect((await api.get('/me')).status).toBe(401);
  });

  it('PLT-03 locks the account for 15 minutes after 5 failed attempts and emails the person', async () => {
    const target = (await createWorld(adminUrl, { label: 'lockout' })).manager;
    const api = client(baseUrl);
    for (let attempt = 1; attempt <= 5; attempt++) {
      const response = await api.post('/auth/sign-in/email', {
        email: target.email,
        password: 'wrong-password',
      });
      expect(response.status).toBe(401);
    }
    // Even the right password is now refused.
    const locked = await api.post('/auth/sign-in/email', {
      email: target.email,
      password: PASSWORD,
    });
    expect(locked.status).toBe(403);
    expect(await locked.text()).toContain('ACCOUNT_LOCKED');
    expect(mailTo(target.email).some((message) => message.subject.includes('locked'))).toBe(true);

    const lockedFor = await withClient(adminUrl, async (admin) => {
      const result = await admin.query<{ seconds: number }>(
        'SELECT extract(epoch FROM locked_until - now())::int AS seconds FROM users WHERE id = $1',
        [target.userId],
      );
      return result.rows[0]!.seconds;
    });
    expect(lockedFor).toBeGreaterThan(14 * 60);
    expect(lockedFor).toBeLessThanOrEqual(15 * 60);

    // After the lock ends the right password works and resets the count.
    await withClient(adminUrl, (admin) =>
      admin.query(`UPDATE users SET locked_until = now() - interval '1 second' WHERE id = $1`, [
        target.userId,
      ]),
    );
    expect(
      (await api.post('/auth/sign-in/email', { email: target.email, password: PASSWORD })).status,
    ).toBe(200);
  });

  it('PLT-03 NFR-04 a new password ends the person’s other sessions, and not one on a station device', async () => {
    const own = await createWorld(adminUrl, { label: 'new-password' });
    const { manager } = own;
    const [here, there] = [
      await signIn(baseUrl, manager.email, own.tenantId),
      await signIn(baseUrl, manager.email, own.tenantId),
    ];
    const phone = await deviceClient(baseUrl, own, manager);
    const sees = async () =>
      Promise.all([here, there, phone].map(async (each) => (await each.get('/me')).status));
    const changed = await here.post('/auth/change-password', {
      currentPassword: PASSWORD,
      newPassword: 'another-long-one',
    });
    expect(changed.status).toBe(200);
    expect(await sees()).toEqual([200, 401, 200]);

    const api = client(baseUrl);
    await api.post('/auth/forget-password/email-otp', { email: manager.email });
    const otp = /\b(\d{6})\b/.exec(mailTo(manager.email).at(-1)!.text)![1];
    const reset = await api.post('/auth/email-otp/reset-password', {
      email: manager.email,
      otp,
      password: PASSWORD,
    });
    expect(reset.status).toBe(200);
    expect(await sees()).toEqual([401, 401, 200]);
  });

  it('NFR-04 signing in again ends the session the browser had, and no other', async () => {
    const own = await createWorld(adminUrl, { label: 'again' });
    const { manager } = own;
    const other = await signIn(baseUrl, manager.email, own.tenantId);
    const here = client(baseUrl);
    const enter = () =>
      here.post('/auth/sign-in/email', { email: manager.email, password: PASSWORD });
    await enter();
    const cookie = [...here.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    const session = async (headers = { cookie }) =>
      (await client(baseUrl).request('GET', '/auth/get-session', undefined, headers)).json();
    expect(await session()).toMatchObject({ user: { id: manager.userId } });
    const again = await enter();
    expect(again.status).toBe(200);
    expect(await session()).toBeNull();
    expect(await (await here.get('/auth/get-session')).json()).not.toBeNull();
    expect((await other.get('/me')).status).toBe(200);
  });

  it('NFR-06 refuses a password that everybody tries first, wherever one is chosen', async () => {
    const own = await createWorld(adminUrl, { label: 'common' });
    const { manager } = own;
    const refused = async (answer: Response) => {
      expect(answer.status).toBe(400);
      expect(await answer.json()).toMatchObject({ code: 'PASSWORD_COMMON' });
    };
    const here = await signIn(baseUrl, manager.email, own.tenantId);
    const newPassword = 'Password1';
    await refused(
      await here.post('/auth/change-password', { currentPassword: PASSWORD, newPassword }),
    );
    const api = client(baseUrl);
    await api.post('/auth/forget-password/email-otp', { email: manager.email });
    const otp = /\b(\d{6})\b/.exec(mailTo(manager.email).at(-1)!.text)![1];
    const reset = (password: string) =>
      api.post('/auth/email-otp/reset-password', { email: manager.email, otp, password });
    await refused(await reset('iloveyou'));
    await refused(
      await api.post('/invitations/accept', {
        tenantId: own.tenantId,
        token: own.invitation.token,
        password: '12345678',
      }),
    );
    await refused(
      await api.post('/sign-up', {
        name: 'Ada Obi',
        email: `common-${own.tenantId.slice(0, 8)}@example.com`,
        password: 'qwertyuiop',
        phone: '08030000000',
        businessName: 'Common',
        stationCount: 1,
        accepted: LEGAL_VERSIONS,
      }),
    );
    // The code still works: nothing of it was used up.
    expect((await reset('a-rare-one-of-mine')).status).toBe(200);
  });

  it('PLT-03 NFR-04 takes ten tries an hour at the present password', async () => {
    const own = await createWorld(adminUrl, { label: 'password-tries' });
    const person = await signIn(baseUrl, own.manager.email, own.tenantId);
    const answers: number[] = [];
    for (let attempt = 1; attempt <= 11; attempt++)
      answers.push(
        (
          await person.post('/auth/change-password', {
            currentPassword: 'wrong-password',
            newPassword: 'another-long-one',
          })
        ).status,
      );
    expect(answers).toEqual([...Array<number>(10).fill(400), 429]);
  });

  it('PLT-03 a successful sign-in resets the failure count', async () => {
    const target = (await createWorld(adminUrl, { label: 'reset' })).manager;
    const api = client(baseUrl);
    for (let attempt = 1; attempt <= 4; attempt++) {
      await api.post('/auth/sign-in/email', { email: target.email, password: 'wrong-password' });
    }
    expect(
      (await api.post('/auth/sign-in/email', { email: target.email, password: PASSWORD })).status,
    ).toBe(200);
    await api.post('/auth/sign-in/email', { email: target.email, password: 'wrong-password' });
    expect(
      (
        await client(baseUrl).post('/auth/sign-in/email', {
          email: target.email,
          password: PASSWORD,
        })
      ).status,
    ).toBe(200);
  });

  it('PLT-03 routes outside the allow-list are not served', async () => {
    const api = await signIn(baseUrl, world.owner.email);
    expect(
      (await api.post('/auth/organization/create', { name: 'Mine', slug: 'mine' })).status,
    ).toBe(404);
    expect(
      (await api.post('/auth/organization/delete', { organizationId: world.tenantId })).status,
    ).toBe(404);
  });

  it('PLT-03 tenant routes refuse a caller without a session', async () => {
    expect((await client(baseUrl).get('/me')).status).toBe(401);
    expect((await client(baseUrl).get('/staff')).status).toBe(401);
  });
});

describe('PLT-08 several businesses per person', () => {
  let other: World;

  beforeAll(async () => {
    other = await createWorld(adminUrl, { label: 'second' });
    // The first world's owner is also an accountant in the second business.
    await withClient(adminUrl, async (admin) => {
      const membership = await admin.query<{ id: string }>(
        `INSERT INTO memberships (tenant_id, user_id, staff_number) VALUES ($1, $2, '0009') RETURNING id`,
        [other.tenantId, world.owner.userId],
      );
      await admin.query(
        `INSERT INTO role_assignments (tenant_id, membership_id, role, station_id) VALUES ($1, $2, 'accountant', NULL)`,
        [other.tenantId, membership.rows[0]!.id],
      );
    });
  });

  it('PLT-08 ROLE-06 lists every business the person belongs to and switches between them', async () => {
    const api = await signIn(baseUrl, world.owner.email);
    const list = (await (await api.get('/auth/organization/list')).json()) as { id: string }[];
    expect(list.map((business) => business.id).sort()).toEqual(
      [world.tenantId, other.tenantId].sort(),
    );

    // No business chosen yet: /me answers, tenant routes ask for a choice.
    const before = await (await api.get('/me')).json();
    expect(before.businesses).toHaveLength(2);
    const none = await api.get('/settings');
    expect(none.status).toBe(403);
    expect(await none.text()).toContain('NO_ACTIVE_TENANT');

    expect(
      (await api.post('/auth/organization/set-active', { organizationId: world.tenantId })).status,
    ).toBe(200);
    expect((await (await api.get('/settings')).json()).name).toBe(world.name);
    expect((await (await api.get('/me')).json()).roles).toEqual([
      expect.objectContaining({ role: 'owner', stationId: null }),
    ]);

    expect(
      (await api.post('/auth/organization/set-active', { organizationId: other.tenantId })).status,
    ).toBe(200);
    expect((await (await api.get('/settings')).json()).name).toBe(other.name);
    const me = await (await api.get('/me')).json();
    expect(me.activeTenantId).toBe(other.tenantId);
    expect(me.roles).toEqual([expect.objectContaining({ role: 'accountant', stationId: null })]);
  });

  it('PLT-08 the active business decides what the caller may do', async () => {
    const api = await signIn(baseUrl, world.owner.email, other.tenantId);
    // An accountant in the second business may not change its settings, though an owner in the first.
    expect((await api.patch('/settings', { receiptFooter: 'x' })).status).toBe(403);
    await api.post('/auth/organization/set-active', { organizationId: world.tenantId });
    expect((await api.patch('/settings', { receiptFooter: 'x' })).status).toBe(200);
  });

  it('PLT-08 a person cannot make a business they do not belong to active', async () => {
    const api = await signIn(baseUrl, world.manager.email);
    const response = await api.post('/auth/organization/set-active', {
      organizationId: other.tenantId,
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
  });
});
