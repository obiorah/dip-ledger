// pnpm db:migrate: creates the app_owner and app_user roles, then applies the SQL migrations as app_owner.
import { loadRootEnv, requireEnv } from '../src/env.js';
import { migrateDatabase } from '../src/migrate.js';

loadRootEnv();
await migrateDatabase({
  // Optional where the roles are made by hand (a managed database); required for the local stack and CI.
  adminUrl: process.env.DATABASE_ADMIN_URL,
  ownerUrl: requireEnv('DATABASE_OWNER_URL'),
  appUrl: requireEnv('DATABASE_URL'),
});
console.log('Migrations applied.');
