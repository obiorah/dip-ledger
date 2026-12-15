import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

// Hashes for secrets stored in tenant tables, shared by the API and the seed so both write one format.
// Server-side only (node:crypto).

const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
) => Promise<Buffer>;

/** Long random secrets (device secrets, invitation tokens) need no salt or work factor. */
export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * PLT-05: PINs are short, so they get scrypt with a per-PIN salt. The lockout after 5 wrong tries is
 * what really protects a 4-digit PIN; the hash protects it if the database leaks.
 */
export async function hashPin(pin: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(pin, salt, 32);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPin(pin: string, stored: string): Promise<boolean> {
  const [scheme, salt, key] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !key) return false;
  const expected = Buffer.from(key, 'base64');
  const actual = await scryptAsync(pin, Buffer.from(salt, 'base64'), expected.length);
  return timingSafeEqual(actual, expected);
}
