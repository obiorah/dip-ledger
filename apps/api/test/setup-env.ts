// Runs in each test worker before its tests: the app connects as app_user to the run's test database,
// and storage settings come from the root .env (CI sets them in the workflow).
import { existsSync } from 'node:fs';
import { inject } from 'vitest';

const envFile = new URL('../../../.env', import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);
process.env.DATABASE_URL = inject('testDatabase').appUrl;
