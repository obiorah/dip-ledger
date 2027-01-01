/* global console, process, setTimeout, URL */
// NOT-04, ADR 0028: the daily summary of 200 businesses at the same minute, by a running worker on the database of
// `pnpm db:seed-year` (one business of 20 stations, 199 of one). Sets every business's time to this minute, puts its
// job on the queue as the schedule would, and waits until every owner's summary is raised and emailed.
//   node --env-file=<the year's settings> apps/api/test-speed/year/summaries.mjs
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import pg from 'pg';

const url = new URL(process.env.DATABASE_ADMIN_URL);
url.pathname = '/dip_ledger_year';
const db = new pg.Client({ connectionString: url.href });
await db.connect();
const redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: null });
const queue = new Queue('dip-ledger', { connection: redis });
const began = new Date();
const { rows: tenants } = await db.query(
  `UPDATE tenants SET summary_time = date_trunc('minute', now() AT TIME ZONE 'Africa/Lagos')::time, summary_time_set_at = now() - interval '2 days'
    RETURNING id`,
);
await queue.addBulk(
  tenants.map(({ id }) => ({
    name: 'tanks',
    data: { tenantId: id },
    opts: { removeOnComplete: true },
  })),
);
const counts = `SELECT count(DISTINCT n.id)::int AS raised, count(d.id) FILTER (WHERE d.status = 'sent')::int AS sent
  FROM notifications n LEFT JOIN notification_deliveries d ON d.notification_id = n.id AND d.channel = 'email'
 WHERE n.type = 'daily_summary' AND n.created_at >= $1`;
let raisedIn = null;
for (;;) {
  const { raised, sent } = (await db.query(counts, [began])).rows[0];
  const seconds = ((Date.now() - began.getTime()) / 1000).toFixed(1);
  if (raised >= tenants.length) raisedIn ??= seconds;
  if (sent >= tenants.length || Date.now() - began.getTime() > 60_000) {
    console.log(
      `${tenants.length} businesses: ${raised} summaries raised in ${raisedIn} s, ${sent} emailed in ${seconds} s`,
    );
    break;
  }
  await new Promise((done) => setTimeout(done, 200));
}
await queue.close();
redis.disconnect();
await db.end();
