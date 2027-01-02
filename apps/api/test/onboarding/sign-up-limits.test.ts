// ONB-01: how much one internet address, and everybody together, may ask of the public endpoints. The limit over all
// sign-ups counts the whole platform, so this file has a database of its own.
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LEGAL_VERSIONS } from '@dip-ledger/domain';
import type { PlatformSettings, PlatformTenantDetail } from '@dip-ledger/contracts';
import { createTestDatabase, withClient, type TestDatabase } from '@dip-ledger/db/testing';
import { RateLimiter } from '../../src/common/rate-limiter.js';
import type { MailMessage } from '../../src/mail/mail.service.js';
import { newAdmin, type TestAdmin } from '../support/console.js';
import { bootApp, client, createWorld } from '../support/world.js';

let database: TestDatabase;
let app: INestApplication;
let baseUrl: string;
let mail: MailMessage[];
let admin: TestAdmin;

beforeAll(async () => {
  database = await createTestDatabase();
  process.env.DATABASE_URL = database.appUrl;
  process.env.DATABASE_CONSOLE_URL = database.consoleUrl;
  process.env.DATABASE_KEYS_URL = database.keysUrl;
  ({ app, baseUrl, mail } = await bootApp());
  admin = await newAdmin(app, baseUrl);
});
afterAll(async () => {
  await app?.close();
  await database?.drop();
});
beforeEach(() => {
  mail.length = 0;
});

const sql = <T extends object>(text: string, values: unknown[] = []) =>
  withClient(database.adminUrl, async (pg) => (await pg.query<T>(text, values)).rows);
const newAddress = () => `new-${randomUUID().slice(0, 8)}@example.com`;
const form = (email = newAddress()) => ({
  name: 'Amaka Obi',
  email,
  phone: '0803 123 4567',
  password: 'a-long-password',
  businessName: 'Obi Fuels Ltd',
  stationCount: 2,
  accepted: LEGAL_VERSIONS,
});
const read = async (response: Response) => ({
  status: response.status,
  ...((await response.json().catch(() => ({}))) as { code?: string; message?: string }),
});
const together = async (n: number, send: () => Promise<Response>) => {
  const answers = await Promise.all(Array.from({ length: n }, send));
  return answers.map(({ status }) => status);
};

describe('limits per internet address', () => {
  it('ONB-01 20 sign-ups an hour from one address, sent together, and says what to do', async () => {
    const web = client(baseUrl);
    const started = Date.now();
    const statuses = await together(60, () => web.post('/sign-up', form()));
    expect(statuses.filter((status) => status === 202)).toHaveLength(20);
    expect(statuses.filter((status) => status === 429)).toHaveLength(40);
    expect(mail).toHaveLength(20);

    const refused = await read(await web.post('/sign-up', form()));
    expect(refused).toMatchObject({ status: 429, code: 'TOO_MANY_FROM_ADDRESS' });
    expect(refused.message).toMatch(
      /^Too many sign-ups from this internet connection in the last hour\. Try again in \d+ minutes, or use another connection, such as mobile data instead of Wi-Fi\.$/,
    );
    // Refused before the password is hashed: 100 refusals take less time than a few hashes would.
    const before = Date.now();
    await together(100, () => web.post('/sign-up', form()));
    expect(Date.now() - before).toBeLessThan(Math.max(1000, before - started));
    expect((await client(baseUrl).post('/sign-up', form())).status).toBe(202);
  });

  it('ONB-01 a header typed by the caller does not buy more', async () => {
    const web = client(baseUrl);
    const typed = (n: number) =>
      web.request('POST', '/sign-up', form(), {
        'x-forwarded-for': `${[...randomBytes(4)].join('.')}, 197.210.9.${n}`,
      });
    const statuses = await together(25, () => typed(1));
    expect(statuses.filter((status) => status === 202)).toHaveLength(20);
    expect((await typed(2)).status).toBe(202);
  });

  it('PLT-03 wrong passwords count per address, over all accounts; right ones do not', async () => {
    const world = await createWorld(database.adminUrl);
    const web = client(baseUrl);
    const signIn = (email: string, password: string) =>
      web.post('/auth/sign-in/email', { email, password });
    for (let i = 0; i < 3; i++)
      expect((await signIn(world.owner.email, 'correct-horse-battery')).status).toBe(200);
    for (let round = 0; round < 5; round++)
      expect(new Set(await together(20, () => signIn(newAddress(), 'wrong-password')))).toEqual(
        new Set([401]),
      );
    expect(await read(await signIn(world.owner.email, 'correct-horse-battery'))).toMatchObject({
      status: 429,
      code: 'TOO_MANY_FROM_ADDRESS',
    });
  });

  it('DEV-01 PLT-04 guessed registration codes and invitations are limited per address', async () => {
    const web = client(baseUrl);
    const statuses = [
      ...(await together(50, () => web.post('/device/register', { code: 'ABCD2345' }))),
      ...(await together(50, () =>
        web.post('/invitations/accept', {
          tenantId: randomUUID(),
          token: randomBytes(32).toString('base64url'),
          password: 'a-long-password',
        }),
      )),
    ];
    expect(statuses.filter((status) => status === 429)).toEqual([]);
    expect((await web.post('/device/register', { code: 'ABCD2345' })).status).toBe(429);
  });

  it('ADM-01 wrong passwords for the console are limited per address', async () => {
    const web = client(baseUrl);
    const signIn = () =>
      web.request(
        'POST',
        '/platform/auth/sign-in/email',
        { email: newAddress(), password: 'a-wrong-password' },
        { origin: process.env.ADMIN_URL! },
      );
    const statuses = await together(25, signIn);
    expect(statuses.filter((status) => status === 429)).toHaveLength(5);
  });
});

describe('codes by email', () => {
  it('PLT-03 five sign-in codes an hour to one address, the same with and without an account', async () => {
    const world = await createWorld(database.adminUrl);
    for (const email of [world.owner.email, newAddress()]) {
      const ask = (to: string) =>
        // Each from another internet address: this limit is the email address's own.
        client(baseUrl).post('/auth/email-otp/send-verification-otp', {
          email: to,
          type: 'sign-in',
        });
      for (let i = 0; i < 5; i++) expect((await ask(email)).status).toBe(200);
      expect(await read(await ask(email.toUpperCase()))).toMatchObject({
        status: 429,
        code: 'TOO_MANY_CODES',
      });
    }
    expect(mail.filter(({ to }) => to === world.owner.email)).toHaveLength(5);
  });
});

describe('the limit over all sign-ups', () => {
  it('ONB-01 stops at the number in the console, tells every admin once, and goes on after an hour', async () => {
    await sql(`UPDATE signup_codes SET sent_at = sent_at - interval '2 hours'`);
    const set = (perHour: number) =>
      admin.api.request('PUT', '/platform/settings/sign-up-emails', { perHour });
    expect((await set(5)).status).toBe(400);
    expect((await set(12)).status).toBe(204);
    const settings = (await (await admin.api.get('/platform/settings')).json()) as PlatformSettings;
    expect(settings.signUpEmailsPerHour).toBe(12);

    const signUp = () => client(baseUrl).post('/sign-up', form());
    const statuses = await together(20, signUp);
    expect(statuses.filter((status) => status === 202)).toHaveLength(12);
    const refused = await read(await signUp());
    expect(refused).toMatchObject({ status: 503, code: 'SIGN_UP_BUSY' });
    expect(refused.message).toContain('Try again in an hour');
    const notices = () => mail.filter(({ subject }) => subject.startsWith('Sign-up has reached'));
    await expect.poll(() => notices().map(({ to }) => to)).toEqual([admin.email]);
    expect(mail).toHaveLength(13);

    await sql(`UPDATE signup_codes SET sent_at = sent_at - interval '61 minutes'`);
    expect((await signUp()).status).toBe(202);
    await set(200);
  });
});

describe('repeated trials', () => {
  it('ONB-02 a second trial is not refused, and the console shows it', async () => {
    const email = newAddress();
    const open = async () => {
      await sql(`UPDATE signup_codes SET sent_at = sent_at - interval '2 hours'`);
      const web = client(baseUrl);
      const { signUpId } = (await (await web.post('/sign-up', form(email))).json()) as {
        signUpId: string;
      };
      const text = mail.filter(({ to }) => to === email).at(-1)!.text;
      const done = await web.post('/sign-up/verify', {
        signUpId,
        code: /\b(\d{6})\b/.exec(text)![1],
      });
      expect(done.status).toBe(201);
      return ((await done.json()) as { tenantId: string }).tenantId;
    };
    const tenants = [await open(), await open(), await open()];
    const before = [];
    for (const id of tenants) {
      const tenant = (await (
        await admin.api.get(`/platform/tenants/${id}`)
      ).json()) as PlatformTenantDetail;
      before.push(tenant.trialsBefore);
    }
    expect(before).toEqual([0, 1, 2]);
  });
});

describe('the counts in Redis', () => {
  const request = (address: string) =>
    ({ socket: { remoteAddress: address }, headers: {} }) as never;
  const limiterOn = (url: string) => {
    const before = process.env.REDIS_URL;
    process.env.JOBS_CAPTURE = 'false';
    process.env.REDIS_URL = url;
    try {
      return new RateLimiter();
    } finally {
      process.env.JOBS_CAPTURE = 'true';
      process.env.REDIS_URL = before;
    }
  };
  const use = (limiter: RateLimiter, address: string, failuresOnly = false) =>
    limiter.perAddress(
      request(address),
      'signUp',
      () => Promise.resolve(true),
      () => failuresOnly,
    );

  it('ONB-01 two API processes count together, for an hour, and a success is taken off', async () => {
    const url = new URL(process.env.REDIS_URL!);
    url.pathname = '/14';
    const redis = new Redis(url.href);
    const [one, two] = [limiterOn(url.href), limiterOn(url.href)];
    const address = `198.18.${randomBytes(2).join('.')}`;
    const key = `dip-ledger:limit:address:signUp:${address}`;
    try {
      await redis.ping();
      await new Promise((done) => setTimeout(done, 300));
      await use(one, address, true);
      expect(await redis.get(key)).toBe('0');
      expect(await redis.ttl(key)).toBeGreaterThan(3500);
      for (let i = 0; i < 10; i++) await Promise.all([use(one, address), use(two, address)]);
      await expect(use(one, address)).rejects.toMatchObject({ status: 429 });
      await expect(use(two, address)).rejects.toMatchObject({ status: 429 });
    } finally {
      await redis.del(key);
      redis.disconnect();
      one.onModuleDestroy();
      two.onModuleDestroy();
    }
  });

  it('ONB-01 without Redis nobody is kept out by that', async () => {
    const limiter = limiterOn('redis://127.0.0.1:1');
    try {
      const started = Date.now();
      await expect(use(limiter, '198.18.0.1')).resolves.toBe(true);
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      limiter.onModuleDestroy();
    }
  });
});
