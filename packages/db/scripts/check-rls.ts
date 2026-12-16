// pnpm db:check-rls: fails if any tenant table lacks tenant_id, forced RLS or the tenant policy,
// or if app_user could bypass RLS (PLT-01, PLT-02). CI runs it after migrating a fresh database.
import pg from 'pg';
import { loadRootEnv, requireEnv } from '../src/env.js';
import { checkRls } from '../src/rls-check.js';

loadRootEnv();
const client = new pg.Client({ connectionString: requireEnv('DATABASE_OWNER_URL') });
await client.connect();
try {
  const problems = await checkRls(client);
  if (problems.length > 0) {
    console.error(`RLS check failed (${problems.length}):`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exitCode = 1;
  } else {
    console.log('RLS check passed: every tenant table is isolated and app_user cannot bypass RLS.');
  }
} finally {
  await client.end();
}
