// pnpm db:min-app-version <version | none> "<reason>": sets the oldest station app version that may
// upload (DEV-12), from now on. Stands in for the platform console's setting (ADM-09, P1.8).
import pg from 'pg';
import { loadRootEnv, requireEnv } from '../src/env.js';

const [version, reason] = process.argv.slice(2);
if (!version || !reason?.trim() || !/^(none|\d+\.\d+\.\d+)$/.test(version)) {
  console.error('Usage: pnpm db:min-app-version <major.minor.patch | none> "<reason>"');
  process.exit(1);
}

loadRootEnv();
const client = new pg.Client({ connectionString: requireEnv('DATABASE_OWNER_URL') });
await client.connect();
try {
  await client.query('INSERT INTO min_app_versions (version, reason) VALUES ($1, $2)', [
    version === 'none' ? null : version,
    reason.trim(),
  ]);
} finally {
  await client.end();
}
console.log(
  version === 'none'
    ? 'Every app version may upload.'
    : `Apps older than ${version} cannot upload until they are updated.`,
);
