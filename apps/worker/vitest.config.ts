import { existsSync } from 'node:fs';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// The worker checks its database role before anything else, so the boot test needs the local Postgres.
const envFile = new URL('../../.env', import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  // SWC emits the decorator metadata Nest's dependency injection needs.
  plugins: [swc.vite()],
  // Nest loads its modules lazily, so the first boot on a cold disk can pass Vitest's 5 s default.
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Jobs stay in the process and no mail goes out.
    env: {
      JOBS_CAPTURE: 'true',
      PUSH_CAPTURE: 'true',
      MAIL_CAPTURE: 'true',
      SMTP_URL: 'smtp://127.0.0.1:1',
      MAIL_FROM: 'Dip Ledger <no-reply@dipledger.com>',
    },
  },
});
