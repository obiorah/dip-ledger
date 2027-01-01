import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { authSettingsFromEnv } from '../src/auth/auth.config.js';
import { assertReadyToStart, startProblems } from '../src/common/start-check.js';

const root = resolve(import.meta.dirname, '../../..');
// The committed files themselves, so the check can't drift from them.
const example = parseEnv(readFileSync(resolve(root, '.env.example'), 'utf8'));

const long = 'f3b1c9d8e7a6540312f3b1c9d8e7a654';
const good: Record<string, string> = {
  NODE_ENV: 'production',
  APP_ENVIRONMENT: 'production',
  DATABASE_URL: `postgresql://app_user:${long}@db:5432/dip_ledger`,
  DATABASE_CONSOLE_URL: `postgresql://app_console:${long}@db:5432/dip_ledger`,
  DATABASE_KEYS_URL: `postgresql://app_keys:${long}@db:5432/dip_ledger`,
  DATABASE_ERASER_URL: `postgresql://app_sample_eraser:${long}@db:5432/dip_ledger`,
  BETTER_AUTH_SECRET: long,
  S3_ACCESS_KEY_ID: 'dip-ledger-api',
  S3_SECRET_ACCESS_KEY: long,
  S3_ENDPOINT: 'https://files.dipledger.com',
  SYNC_JWT_PRIVATE_KEY: long,
  BILLING_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
  PROVIDER_KEYS_ENCRYPTION_KEY: Buffer.alloc(32, 2).toString('base64'),
  API_URL: 'https://api.dipledger.com',
  APP_URL: 'https://app.dipledger.com',
  ADMIN_URL: 'https://admin.dipledger.com',
  SYNC_URL: 'https://sync.dipledger.com',
  AUTH_COOKIE_DOMAIN: 'dipledger.com',
  TRUSTED_PROXIES: '10.0.1.0/24',
};

describe('NFR-05 a server on the internet does not start with a local setting', () => {
  it('NFR-05 starts with its own settings, in staging and in production', () => {
    expect(startProblems(good)).toEqual([]);
    expect(startProblems({ ...good, APP_ENVIRONMENT: 'staging' })).toEqual([]);
  });

  it('NFR-05 NOT-07 takes no key for push messages, or its own, but not that of the template', () => {
    expect(startProblems({ ...good, VAPID_PRIVATE_KEY: long })).toEqual([]);
    expect(startProblems({ ...good, VAPID_PRIVATE_KEY: example.VAPID_PRIVATE_KEY })).toHaveLength(
      1,
    );
  });

  it.each(['staging', 'production'])(
    'NFR-05 refuses each value of .env.example in %s',
    (APP_ENVIRONMENT) => {
      const refused = Object.keys(good).filter((name) => name !== 'NODE_ENV');
      for (const name of refused.filter((name) => name !== 'APP_ENVIRONMENT')) {
        const env = { ...good, APP_ENVIRONMENT, [name]: example[name] };
        expect(startProblems(env).join('\n'), name).toContain(name);
      }
      for (const name of ['S3_AUTO_CREATE_BUCKET'])
        expect(startProblems({ ...good, APP_ENVIRONMENT, [name]: example[name] })).toHaveLength(1);
    },
  );

  it('NFR-05 never writes a password or a key into the log', () => {
    const env = {
      ...good,
      BETTER_AUTH_SECRET: 'short-one',
      DATABASE_URL: 'postgresql://app_user:abc@db/x',
    };
    expect(() => assertReadyToStart(env)).toThrow(/2 setting\(s\) to put right/);
    expect(startProblems(env).join()).not.toMatch(/short-one|abc/);
  });

  it("NFR-05 refuses one key for two uses, a superuser for the API, and tests' switches", () => {
    const problem = (change: Record<string, string>) => startProblems({ ...good, ...change });
    expect(problem({ PROVIDER_KEYS_ENCRYPTION_KEY: good.BILLING_ENCRYPTION_KEY! })).toHaveLength(1);
    expect(problem({ DATABASE_URL: `postgresql://postgres:${long}@db/dip_ledger` })).toEqual([
      'DATABASE_URL must connect as app_user.',
    ]);
    expect(problem({ MAIL_CAPTURE: 'true' })).toHaveLength(1);
    expect(problem({ PAYSTACK_URL: 'http://localhost:4099' })).toHaveLength(1);
    expect(problem({ AUTH_COOKIE_DOMAIN: 'example.com' })).toHaveLength(2);
  });

  it('NFR-05 asks a production build to say where it runs, and leaves a PC alone', () => {
    expect(startProblems({ NODE_ENV: 'production' })).toHaveLength(1);
    expect(startProblems({ ...example, NODE_ENV: 'production' })).toEqual([]);
    expect(startProblems({})).toEqual([]);
  });

  it('NFR-05 staging and production use two cookie names, as they share one domain', () => {
    const prefix = (APP_ENVIRONMENT: string) =>
      authSettingsFromEnv({ ...good, APP_ENVIRONMENT }).cookiePrefix;
    expect(prefix('staging')).toBe('dl-staging');
    expect(prefix('production')).toBeUndefined();
  });
});
