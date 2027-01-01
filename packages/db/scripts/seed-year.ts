// pnpm db:seed-year [--days 365] [--stations 20] [--items 3000] [--small 199]: the database dip_ledger_year, made
// new each time: one business after a year of work, and small ones beside it, to measure on (NFR-02, ADR 0028).
// It is never part of pnpm db:seed, and it writes to no other database. The history is written under the schema of
// migration 0059; the migrations after it then run on a year of data and are timed.
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from 'better-auth/crypto';
import pg from 'pg';
import { loadRootEnv, requireEnv } from '../src/env.js';
import { migrateDatabase } from '../src/migrate.js';
import { hashPin, sha256 } from '../src/secrets.js';

loadRootEnv();
const NAME = 'dip_ledger_year';
const HISTORY_UNTIL = '0059';
const ENTERPRISE_V1 = '00000000-0000-4000-8000-000000000103';
const option = (name: string, otherwise: number) => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? otherwise : Number(process.argv[at + 1]);
};
const [days, stations, items, small] = [
  option('days', 365),
  option('stations', 20),
  option('items', 3000),
  option('small', 199),
];
const on = (url: string, database: string) => {
  const to = new URL(url);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(to.hostname))
    throw new Error('Local only: the database must be on this machine.');
  to.pathname = `/${database}`;
  return to.toString();
};
const env = (name: string) => (process.env[name] ? on(process.env[name], NAME) : undefined);
const admin = on(requireEnv('DATABASE_ADMIN_URL'), NAME);
const urls = {
  adminUrl: admin,
  ownerUrl: on(requireEnv('DATABASE_OWNER_URL'), NAME),
  appUrl: on(requireEnv('DATABASE_URL'), NAME),
  consoleUrl: env('DATABASE_CONSOLE_URL'),
  keysUrl: env('DATABASE_KEYS_URL'),
};

const started = Date.now();
const say = (text: string) =>
  console.log(`${Math.round((Date.now() - started) / 1000)}s`.padStart(6), text);
const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const sqlOf = (name: string) => readFileSync(file(`year/${name}.sql`), 'utf8');

/** The migrations up to and including the one whose name starts with `tag`. */
function migrationsUntil(tag: string): string {
  const folder = mkdtempSync(join(tmpdir(), 'dip-ledger-year-'));
  cpSync(file('../migrations'), folder, { recursive: true });
  const path = join(folder, 'meta/_journal.json');
  const journal = JSON.parse(readFileSync(path, 'utf8')) as { entries: { tag: string }[] };
  journal.entries = journal.entries.filter((entry) => entry.tag.slice(0, 4) <= tag);
  writeFileSync(path, JSON.stringify(journal));
  return folder;
}

const server = new pg.Client({ connectionString: on(admin, 'postgres') });
await server.connect();
await server.query(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
await server.query(`CREATE DATABASE ${NAME}`);
await server.end();
await migrateDatabase(urls, migrationsUntil(HISTORY_UNTIL));
say(`${NAME} is at migration ${HISTORY_UNTIL}`);

const AT_ONCE = 3;
const connections = Array.from(
  { length: AT_ONCE },
  () => new pg.Client({ connectionString: admin }),
);
for (const connection of connections) await connection.connect();
const db = connections[0]!;
const passwordHash = await hashPassword('dipledger-demo');
const pinHash = await hashPin('1357');
const one = async <T>(text: string, values: unknown[]) =>
  (await db.query<T & pg.QueryResultRow>(text, values)).rows[0]!;
const inTransaction = async (
  settings: Record<string, string | number>,
  sql: string,
  db: pg.Client,
) => {
  await db.query('BEGIN');
  for (const [name, value] of Object.entries(settings))
    await db.query('SELECT set_config($1, $2, true)', [`year.${name}`, String(value)]);
  await db.query("SET LOCAL work_mem = '128MB'");
  await db.query(sql);
  await db.query('COMMIT');
};

/** The stations whose history is still to be written. */
const histories: { tenant: string; station: string; index: number; days: number }[] = [];

async function business(key: string, name: string, count: number, length: number, goods: number) {
  const tenant = (
    await one<{ id: string }>(
      `INSERT INTO tenants (name, slug, created_at) VALUES ($1, $2, now() - interval '400 days') RETURNING id`,
      [name, key],
    )
  ).id;
  await db.query(
    `INSERT INTO subscriptions (tenant_id, plan_version_id, status) VALUES ($1, $2, 'active')`,
    [tenant, ENTERPRISE_V1],
  );
  let number = 0;
  const person = async (role: string, station: string | null, email?: string) => {
    number += 1;
    const id = crypto.randomUUID();
    await db.query(
      'INSERT INTO users (id, name, email, email_verified) VALUES ($1, $2, $3, true)',
      [id, `${role.replaceAll('_', ' ')} ${number}`, email ?? `${id}@no-email.dipledger.invalid`],
    );
    if (email)
      await db.query(
        `INSERT INTO accounts (account_id, provider_id, user_id, password) VALUES ($1, 'credential', $2, $3)`,
        [id, id, passwordHash],
      );
    await db.query(
      `WITH m AS (INSERT INTO memberships (tenant_id, user_id, staff_number, created_at)
                  VALUES ($1, $2, $3, now() - interval '400 days') RETURNING id),
            p AS (INSERT INTO staff_pins (tenant_id, membership_id, pin_hash) SELECT $1, id, $6 FROM m)
       INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
       SELECT $1, id, $4, $5, now() - interval '400 days' FROM m`,
      [tenant, id, String(number).padStart(4, '0'), role, station, pinHash],
    );
  };
  await person('owner', null, `owner.${key}@example.com`);
  await person('accountant', null, `accountant.${key}@example.com`);
  await db.query(
    `INSERT INTO suppliers (tenant_id, name, created_by) SELECT $1, 'Lagos Wholesale', user_id FROM memberships WHERE tenant_id = $1 LIMIT 1`,
    [tenant],
  );
  // The items, their prices and barcodes, and a price of petrol and diesel.
  await db.query(
    `WITH c AS (INSERT INTO product_categories (tenant_id, name) SELECT $1, 'Category ' || n FROM generate_series(1, 20) n RETURNING id),
          k AS (SELECT id, row_number() OVER () - 1 AS n FROM c),
          p AS (INSERT INTO products (tenant_id, kind, name, unit, sku, category_id, vat_status, created_at)
                SELECT $1, 'mart', 'Item ' || lpad(g.n::text, 4, '0'), 'piece', 'SKU-' || g.n, k.id, 'standard', now() - interval '400 days'
                  FROM generate_series(1, $2::int) g(n) JOIN k ON k.n = g.n % 20 RETURNING id, sku),
          b AS (INSERT INTO barcodes (tenant_id, product_id, code) SELECT $1, id, (6000000000000 + substr(sku, 5)::int)::text FROM p),
          f AS (SELECT id, CASE preset_key WHEN 'AGO' THEN 118000 ELSE 95000 END AS price FROM products WHERE tenant_id = $1 AND preset_key IN ('PMS', 'AGO')
                UNION ALL SELECT id, 50000 FROM p)
     INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by, set_at)
     SELECT $1, id, price, now() - interval '399 days', (SELECT user_id FROM memberships WHERE tenant_id = $1 LIMIT 1), now() - interval '399 days' FROM f`,
    [tenant, goods],
  );
  for (let n = 0; n < count; n += 1) {
    const station = (
      await one<{ id: string }>(
        `INSERT INTO stations (tenant_id, name, created_at) VALUES ($1, $2, now() - interval '400 days') RETURNING id`,
        [tenant, `Station ${String(n + 1).padStart(2, '0')}`],
      )
    ).id;
    await person('station_manager', station, `manager${n + 1}.${key}@example.com`);
    for (const role of [
      'pump_attendant',
      'pump_attendant',
      'pump_attendant',
      'mart_cashier',
      'mart_cashier',
      'storekeeper',
    ])
      await person(role, station);
    for (const device of ['Forecourt', 'Shop'])
      await db.query(
        `INSERT INTO devices (tenant_id, station_id, name, secret_hash, created_at) VALUES ($1, $2, $3, $4, now() - interval '400 days')`,
        [tenant, station, device, sha256(`${key}-${n}-${device}`)],
      );
    histories.push({ tenant, station, index: n, days: length });
  }
  return tenant;
}

const tenants = [await business('year', 'Year Fuels', stations, days, items)];
for (let n = 1; n <= small; n += 1)
  tenants.push(await business(`small${n}`, `Small Fuels ${n}`, 1, 7, 30));
let written = 0;
await Promise.all(
  connections.map(async (connection) => {
    for (let next = histories.shift(); next; next = histories.shift()) {
      await inTransaction(next, sqlOf('station'), connection);
      written += 1;
      if (next.days === days) say(`${written} stations of the year written`);
    }
  }),
);
say(`${written} stations written`);
await db.query('VACUUM ANALYZE');
say('tidied; now the migrations after it');

const journal = JSON.parse(readFileSync(file('../migrations/meta/_journal.json'), 'utf8')) as {
  entries: { tag: string }[];
};
for (const { tag } of journal.entries.filter((entry) => entry.tag.slice(0, 4) > HISTORY_UNTIL)) {
  const folder = migrationsUntil(tag.slice(0, 4));
  const at = performance.now();
  await migrateDatabase({ ownerUrl: urls.ownerUrl, appUrl: urls.appUrl }, folder);
  console.log(`  migration ${tag}: ${Math.round(performance.now() - at)} ms`);
}
for (const tenant of tenants) await inTransaction({ tenant }, sqlOf('bank'), db);
await db.query('VACUUM ANALYZE');
for (const connection of connections) await connection.end();
say('done. Next: work out the stock positions (pnpm stock:rebuild) on this database');
