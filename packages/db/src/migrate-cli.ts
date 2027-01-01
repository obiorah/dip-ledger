// pnpm db:migrate, and the `migrate` container in staging and production: creates the app_owner and app_user roles, then applies the SQL migrations as app_owner.
import { loadRootEnv, requireEnv } from './env.js';
import { migrateDatabase } from './migrate.js';

loadRootEnv();
await migrateDatabase({
  // Optional where the roles are made by hand (a managed database); required for the local stack and CI.
  adminUrl: process.env.DATABASE_ADMIN_URL,
  ownerUrl: requireEnv('DATABASE_OWNER_URL'),
  appUrl: requireEnv('DATABASE_URL'),
  // Optional: the platform console (ADR 0031), where the API serves it.
  consoleUrl: process.env.DATABASE_CONSOLE_URL,
  keysUrl: process.env.DATABASE_KEYS_URL,
  // Optional: removing sample data (ADR 0034), where the worker runs.
  eraserUrl: process.env.DATABASE_ERASER_URL,
  // Optional: the PowerSync roles and storage database (DEV-02, ADR 0003), where PowerSync runs.
  replicationUrl: process.env.DATABASE_REPLICATION_URL,
  syncStorageUrl: process.env.SYNC_STORAGE_DATABASE_URL,
});
console.log('Migrations applied.');
