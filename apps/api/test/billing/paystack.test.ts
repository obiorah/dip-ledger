// BIL-04: a webhook counts only with Paystack's signature over the exact bytes.
import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { signedByPaystack as check } from '../../src/billing/paystack.js';
import { open, seal } from '../../src/billing/secret-box.js';

const body = Buffer.from('{"event":"charge.success","data":{"amount":4300000}}');
const now = new Date('2027-02-01T10:00:00Z');
const t = Math.floor(now.getTime() / 1000);
const v1 = (secret: string, at = t, raw = body) =>
  createHmac('sha512', secret).update(`${at}.`).update(raw).digest('hex');

afterEach(() => vi.unstubAllEnvs());

/** With the keys of the environment, as ProviderKeys reads them. */
const signedByPaystack = (...[raw, headers, at]: [Buffer, Parameters<typeof check>[1], Date]) => {
  const secretKey = process.env.PAYSTACK_SECRET_KEY || 'sk_test_none';
  const signingSecrets = (process.env.PAYSTACK_WEBHOOK_SECRETS ?? '').split(',').filter(Boolean);
  return check(raw, headers, at, [{ mode: 'test', secretKey, signingSecrets }]) === 'test';
};

describe('BIL-04 the signature', () => {
  it('BIL-04 takes a right signature, also while the secret is being changed', () => {
    vi.stubEnv('PAYSTACK_WEBHOOK_SECRETS', 'whsec_new,whsec_old');
    const header = (secret: string) => ({ signature: `t=${t},v1=whk_1:${v1(secret)}` });
    expect(signedByPaystack(body, header('whsec_new'), now)).toBe(true);
    expect(signedByPaystack(body, header('whsec_old'), now)).toBe(true);
    const both = { signature: `t=${t},v1=whk_9:${'0'.repeat(128)},v1=whk_1:${v1('whsec_new')}` };
    expect(signedByPaystack(body, both, now)).toBe(true);
  });

  it('BIL-04 refuses another secret, another body, an old time and no signature', () => {
    vi.stubEnv('PAYSTACK_WEBHOOK_SECRETS', 'whsec_new');
    vi.stubEnv('PAYSTACK_SECRET_KEY', 'sk_test_x');
    const right = `t=${t},v1=whk_1:${v1('whsec_new')}`;
    expect(signedByPaystack(body, { signature: `t=${t},v1=whk_1:${v1('guess')}` }, now)).toBe(
      false,
    );
    expect(signedByPaystack(Buffer.from(`${String(body)} `), { signature: right }, now)).toBe(
      false,
    );
    expect(signedByPaystack(body, { signature: right }, new Date(now.getTime() + 301_000))).toBe(
      false,
    );
    expect(signedByPaystack(body, { signature: right.replace(`t=${t}`, `t=${t + 1}`) }, now)).toBe(
      false,
    );
    expect(signedByPaystack(body, {}, now)).toBe(false);
    // The old header does not get round the new one.
    const legacy = createHmac('sha512', 'sk_test_x').update(body).digest('hex');
    expect(signedByPaystack(body, { legacy }, now)).toBe(false);
  });

  it('BIL-04 takes the old header only while no signing secret is set', () => {
    vi.stubEnv('PAYSTACK_WEBHOOK_SECRETS', '');
    vi.stubEnv('PAYSTACK_SECRET_KEY', 'sk_test_x');
    const legacy = createHmac('sha512', 'sk_test_x').update(body).digest('hex');
    expect(signedByPaystack(body, { legacy }, now)).toBe(true);
    expect(signedByPaystack(body, { legacy: legacy.replace(/^./, 'z') }, now)).toBe(false);
    vi.stubEnv('PAYSTACK_SECRET_KEY', '');
    expect(signedByPaystack(body, { legacy }, now)).toBe(false);
  });
});

it('BIL-02 an authorisation code is unreadable in the table, and opens only for its own business', () => {
  vi.stubEnv('BILLING_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64'));
  const sealed = seal('AUTH_abc123', 'tenant-a');
  expect(sealed).not.toContain('AUTH_abc123');
  expect(open(sealed, 'tenant-a')).toBe('AUTH_abc123');
  expect(() => open(sealed, 'tenant-b')).toThrow();
  expect(seal('AUTH_abc123', 'tenant-a')).not.toBe(sealed);
});
