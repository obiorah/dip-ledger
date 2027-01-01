import { createHmac, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { ConsoleDatabase } from '@dip-ledger/db';
import { addAdmin } from '../../src/platform/admin-accounts.js';
import { CONSOLE_DATABASE } from '../../src/platform/console-database.js';
import { client, type ApiClient } from './world.js';

/** The code a phone shows for this secret (RFC 6238: SHA-1, 30 seconds, 6 digits). */
export function totp(secret: string, at = Date.now()): string {
  const bits = [...secret.replace(/=+$/, '')]
    .map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0'))
    .join('');
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const mac = createHmac('sha1', key).update(counter).digest();
  const value = mac.readUInt32BE(mac.at(-1)! & 15) & 0x7fffffff;
  return String(value % 1_000_000).padStart(6, '0');
}

/** A browser on the console's address. */
export function consoleClient(baseUrl: string): ApiClient & { cookies: Map<string, string> } {
  const inner = client(baseUrl);
  const request: ApiClient['request'] = (method, path, body, headers = {}) =>
    inner.request(method, path, body, { origin: process.env.ADMIN_URL!, ...headers });
  return {
    ...inner,
    request,
    get: (path) => request('GET', path),
    post: (path, body) => request('POST', path, body ?? {}),
  };
}

export interface TestAdmin {
  email: string;
  password: string;
  secret: string;
  backupCodes: string[];
  api: ReturnType<typeof consoleClient>;
}

export const consoleOf = (app: INestApplication) => app.get<ConsoleDatabase>(CONSOLE_DATABASE);

/** An admin made by the command, signed in for the first time, with the code app set up. */
export async function newAdmin(app: INestApplication, baseUrl: string): Promise<TestAdmin> {
  const email = `admin-${randomUUID()}@example.com`;
  const password = await addAdmin(consoleOf(app), { email, name: 'Test Admin' });
  const api = consoleClient(baseUrl);
  const ok = async (path: string, body: object) => {
    const response = await api.post(`/platform/auth${path}`, body);
    if (response.status !== 200)
      throw new Error(`${path}: ${response.status} ${await response.text()}`);
    return (await response.json()) as Record<string, unknown>;
  };
  await ok('/sign-in/email', { email, password });
  const setUp = await ok('/two-factor/enable', { password });
  const secret = new URL(setUp.totpURI as string).searchParams.get('secret')!;
  await ok('/two-factor/verify-totp', { code: totp(secret) });
  return { email, password, secret, backupCodes: setUp.backupCodes as string[], api };
}
