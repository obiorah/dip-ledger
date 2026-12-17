import { createHash, createPrivateKey, createPublicKey, sign, type KeyObject } from 'node:crypto';

// DEV-02 (ADR 0003): the API signs the PowerSync JWT with an Ed25519 key. PowerSync holds only the
// public half, fetched from GET /sync/jwks, so the sync service can't mint tokens itself.

/** The `aud` PowerSync is configured to accept (infra/powersync/config.yaml). */
export const SYNC_AUDIENCE = 'dip-ledger-sync';

/** A token lives 10 minutes; PowerSync's client fetches a new one before it expires. */
export const SYNC_TOKEN_SECONDS = 10 * 60;

export interface PublicJwk {
  kty: 'OKP';
  crv: 'Ed25519';
  x: string;
  kid: string;
  alg: 'EdDSA';
  use: 'sig';
}

export interface SyncSettings {
  privateKey: KeyObject;
  jwk: PublicJwk;
  /** The PowerSync service URL the app connects to. */
  endpoint: string;
}

/**
 * SYNC_JWT_PRIVATE_KEY is an Ed25519 private key, PKCS#8 DER in base64url. Generate one per
 * environment with `pnpm --filter api sync:keygen`. SYNC_URL is the PowerSync service.
 */
export function syncSettingsFromEnv(env: NodeJS.ProcessEnv = process.env): SyncSettings {
  const raw = env.SYNC_JWT_PRIVATE_KEY;
  const endpoint = env.SYNC_URL;
  if (!raw) throw new Error('SYNC_JWT_PRIVATE_KEY is not set. Add it to .env (see .env.example).');
  if (!endpoint) throw new Error('SYNC_URL is not set. Add it to .env (see .env.example).');
  const privateKey = createPrivateKey({
    key: Buffer.from(raw, 'base64url'),
    format: 'der',
    type: 'pkcs8',
  });
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('SYNC_JWT_PRIVATE_KEY must be an Ed25519 key.');
  }
  const { x } = createPublicKey(privateKey).export({ format: 'jwk' }) as { x: string };
  // The key id is derived from the public key, so a new key gets a new id without configuration.
  const kid = createHash('sha256').update(x).digest('base64url').slice(0, 16);
  return {
    privateKey,
    endpoint,
    jwk: { kty: 'OKP', crv: 'Ed25519', x, kid, alg: 'EdDSA', use: 'sig' },
  };
}

/** A compact JWS (EdDSA) over the claims. */
export function signJwt(settings: SyncSettings, claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = `${encode({ alg: 'EdDSA', typ: 'JWT', kid: settings.jwk.kid })}.${encode(claims)}`;
  const signature = sign(null, Buffer.from(input), settings.privateKey).toString('base64url');
  return `${input}.${signature}`;
}
