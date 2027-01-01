// Runs in each test worker before its tests: the app connects as app_user to the run's test database,
// and storage settings come from the root .env (CI sets them in the workflow).
import { generateKeyPairSync } from 'node:crypto';
import { existsSync } from 'node:fs';
import { inject } from 'vitest';

const envFile = new URL('../../../.env', import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);
process.env.DATABASE_URL = inject('testDatabase').appUrl;
process.env.DATABASE_CONSOLE_URL = inject('testDatabase').consoleUrl;
process.env.DATABASE_KEYS_URL = inject('testDatabase').keysUrl;
process.env.DATABASE_ERASER_URL = inject('testDatabase').eraserUrl;

// Auth and mail defaults for tests, used only where the environment has none. Mail is captured in
// memory (MailService.sent) rather than sent, so tests can read codes and links.
process.env.MAIL_CAPTURE = 'true';
// Jobs and live messages stay in this process (JobQueue.captured); queue.test.ts uses the real Redis.
process.env.JOBS_CAPTURE = 'true';
// ONB-01: the tests call as if through a proxy on this machine, each test client from an address of its own (client()).
process.env.TRUSTED_PROXIES = '127.0.0.1';
process.env.PUSH_CAPTURE = 'true';
process.env.VAPID_PUBLIC_KEY = 'test-public-key';
process.env.VAPID_PRIVATE_KEY = 'test-private-key';
process.env.VAPID_SUBJECT = 'https://dipledger.com';
// ADR 0032: a key for the tests alone.
process.env.PROVIDER_KEYS_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64');
process.env.REDIS_URL ??= 'redis://127.0.0.1:6380';
process.env.BETTER_AUTH_SECRET ??= 'test-only-secret-not-for-any-real-environment-000';
process.env.API_URL ??= 'http://localhost:4000';
process.env.APP_URL ??= 'http://localhost:3000';
process.env.ADMIN_URL ??= 'http://localhost:3001';
process.env.SMTP_URL ??= 'smtp://127.0.0.1:1026';
process.env.MAIL_FROM ??= 'Dip Ledger <no-reply@dipledger.com>';
// DEV-02: a throwaway signing key per test worker, unless the environment sets one.
process.env.SYNC_JWT_PRIVATE_KEY ??= generateKeyPairSync('ed25519')
  .privateKey.export({ format: 'der', type: 'pkcs8' })
  .toString('base64url');
process.env.SYNC_URL ??= 'http://localhost:8080';
