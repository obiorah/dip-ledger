import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

// ADR 0032: the Paystack and ZeptoMail secrets, encrypted with AES-256-GCM and bound to their row. The key is its
// own (not BILLING_ENCRYPTION_KEY) and stays in the environment. While it is changed there are two: the first
// encrypts, either opens, and `pnpm platform:admin reseal-keys` writes every secret again with the first.

function keyRing(): Buffer[] {
  const keys = (process.env.PROVIDER_KEYS_ENCRYPTION_KEY ?? '')
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((text) => Buffer.from(text, 'base64'));
  if (keys.some((key) => key.length !== 32))
    throw new Error('PROVIDER_KEYS_ENCRYPTION_KEY must be 32 bytes in base64 (see .env.example).');
  return keys;
}

export const canSealKeys = () => keyRing().length > 0;

export function sealKeys(secret: unknown, rowId: string): string {
  const [key] = keyRing();
  if (!key) throw new Error('PROVIDER_KEYS_ENCRYPTION_KEY is not set.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(rowId));
  const body = Buffer.concat([cipher.update(JSON.stringify(secret), 'utf8'), cipher.final()]);
  return ['v1', ...[iv, cipher.getAuthTag(), body].map((part) => part.toString('base64'))].join(
    '.',
  );
}

export function openKeys<T>(sealed: string, rowId: string): T {
  const [version, iv, tag, body] = sealed.split('.');
  if (version !== 'v1' || !iv || !tag || !body) throw new Error('Not a sealed value');
  for (const key of keyRing())
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'))
        .setAAD(Buffer.from(rowId))
        .setAuthTag(Buffer.from(tag, 'base64'));
      const plain = Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]);
      return JSON.parse(plain.toString()) as T;
    } catch {
      // Sealed with the other key of the two.
    }
  throw new Error('No key in PROVIDER_KEYS_ENCRYPTION_KEY opens this secret.');
}
