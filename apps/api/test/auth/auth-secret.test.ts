import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { authSettingsFromEnv, EXAMPLE_AUTH_SECRET_PREFIX } from '../../src/auth/auth.config.js';

// The placeholder as committed in .env.example, so the guard can't drift from the file.
const exampleSecret = /^BETTER_AUTH_SECRET=(.*)$/m.exec(
  readFileSync(resolve(import.meta.dirname, '../../../../.env.example'), 'utf8'),
)?.[1];

const base = { API_URL: 'http://localhost:4000', APP_URL: 'http://localhost:3000' };

describe('BETTER_AUTH_SECRET guard', () => {
  it('NFR-05 the .env.example secret starts with the prefix the guard checks', () => {
    expect(exampleSecret?.startsWith(EXAMPLE_AUTH_SECRET_PREFIX)).toBe(true);
  });

  it('NFR-05 refuses to start in production with the .env.example secret', () => {
    expect(() =>
      authSettingsFromEnv({ ...base, NODE_ENV: 'production', BETTER_AUTH_SECRET: exampleSecret }),
    ).toThrow(/public value from \.env\.example/);
  });

  it('NFR-05 allows the .env.example secret outside production', () => {
    for (const NODE_ENV of ['development', 'test', undefined]) {
      expect(
        authSettingsFromEnv({ ...base, NODE_ENV, BETTER_AUTH_SECRET: exampleSecret }).secret,
      ).toBe(exampleSecret);
    }
  });

  it('NFR-05 starts in production with a secret of its own', () => {
    const secret = 'a-production-secret-set-in-the-environment-0000';
    expect(
      authSettingsFromEnv({ ...base, NODE_ENV: 'production', BETTER_AUTH_SECRET: secret }).secret,
    ).toBe(secret);
  });
});
