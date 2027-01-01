import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

// Authorisation codes are kept encrypted (AES-256-GCM). Each is bound to its tenant, so a code copied into
// another tenant's row does not open.

function key(): Buffer {
  const value = Buffer.from(process.env.BILLING_ENCRYPTION_KEY ?? '', 'base64');
  if (value.length !== 32)
    throw new Error('BILLING_ENCRYPTION_KEY must be 32 bytes in base64 (see .env.example).');
  return value;
}

export function seal(plain: string, boundTo: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv).setAAD(Buffer.from(boundTo));
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), body]
    .map((part) => (typeof part === 'string' ? part : part.toString('base64')))
    .join('.');
}

export function open(sealed: string, boundTo: string): string {
  const [version, iv, tag, body] = sealed.split('.');
  if (version !== 'v1' || !iv || !tag || !body) throw new Error('Not a sealed value');
  const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'))
    .setAAD(Buffer.from(boundTo))
    .setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString();
}
