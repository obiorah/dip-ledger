import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

// The two fixed roles (PLT-02, docs/ARCHITECTURE.md "Tenancy and security rules"):
// - app_owner owns the schema and runs migrations. It is never used on a request path.
// - app_user is what the API and worker connect as: no superuser, no BYPASSRLS, owns nothing,
//   so every row-level security policy applies to it.
export const OWNER_ROLE = 'app_owner';
export const APP_ROLE = 'app_user';
// PowerSync (DEV-02, ADR 0003): a replication role that reads only the tables in the `powersync`
// publication, and a role that owns PowerSync's own bucket storage database. Neither is used by
// the API or the worker.
export const REPLICATION_ROLE = 'powersync_replicator';
export const SYNC_STORAGE_ROLE = 'powersync_storage';
/** The platform console (ADR 0031): reads the platform's tables and named columns of a tenant's, nothing else. */
export const CONSOLE_ROLE = 'app_console';
/** ADR 0032: reads the Paystack and ZeptoMail settings, nothing else. */
export const KEYS_ROLE = 'app_keys';
/** ADR 0034: deletes the rows of sample businesses, and sees no other. */
export const SAMPLE_ERASER_ROLE = 'app_sample_eraser';
export const SYNC_PUBLICATION = 'powersync';

export interface MigrateUrls {
  /** A superuser (or a role with CREATEROLE that owns the database). Used only to create the roles. */
  adminUrl?: string | undefined;
  /** Connects as app_owner. */
  ownerUrl: string;
  /** Connects as app_user. Only its password is read, to set the role up. */
  appUrl: string;
  /** Optional: connects as app_console. Without it the role is made, for the grants, but cannot log in. */
  consoleUrl?: string | undefined;
  /** Optional: connects as app_keys, with the same rule. */
  keysUrl?: string | undefined;
  /** Optional: connects as app_sample_eraser, with the same rule. */
  eraserUrl?: string | undefined;
  /** Optional: connects as powersync_replicator. Set where PowerSync runs; only its password is read. */
  replicationUrl?: string | undefined;
  /** Optional: connects as powersync_storage to PowerSync's storage database, which is created if missing. */
  syncStorageUrl?: string | undefined;
}

const migrationsFolder = fileURLToPath(new URL('../migrations', import.meta.url));

/**
 * Creates or updates the two roles (when an admin URL is given), then runs the checked-in SQL
 * migrations as app_owner. Safe to run again; of two runs at once the second waits for the first.
 */
export async function migrateDatabase(
  urls: MigrateUrls,
  folder: string = migrationsFolder,
): Promise<void> {
  if (urls.adminUrl) await bootstrapRoles({ ...urls, adminUrl: urls.adminUrl });
  // Two containers that start together must not both apply a migration. The lock has its own connection, in this
  // database, and goes with it if the process dies.
  const lock = new pg.Client({ connectionString: urls.ownerUrl });
  const pool = new pg.Pool({ connectionString: urls.ownerUrl, max: 1 });
  try {
    await lock.connect();
    await lock.query('SELECT pg_advisory_lock(hashtext($1))', ['dip-ledger:migrate']);
    await migrate(drizzle(pool), { migrationsFolder: folder });
    if (urls.replicationUrl) await grantPublishedTables(pool);
  } finally {
    await pool.end();
    await lock.end();
  }
}

/**
 * ADR 0003: PowerSync's replication role may read the published tables and nothing else. Run as
 * app_owner, which owns them, after every migration, so a newly published table is readable.
 */
async function grantPublishedTables(pool: pg.Pool): Promise<void> {
  const { rows } = await pool.query<{ name: string }>(
    `SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_publication_tables WHERE pubname = $1`,
    [SYNC_PUBLICATION],
  );
  for (const { name } of rows) await pool.query(`GRANT SELECT ON ${name} TO ${REPLICATION_ROLE}`);
}

async function bootstrapRoles({
  adminUrl,
  ownerUrl,
  appUrl,
  consoleUrl,
  keysUrl,
  eraserUrl,
  replicationUrl,
  syncStorageUrl,
}: MigrateUrls & { adminUrl: string }): Promise<void> {
  const owner = parseRoleUrl(ownerUrl, OWNER_ROLE);
  const app = parseRoleUrl(appUrl, APP_ROLE);
  // Roles are cluster-wide, so two databases migrating at once (parallel test runs) must not race.
  // Advisory locks belong to one database, so take it in the fixed `postgres` database: a lock in
  // each test's own database would never make the other run wait.
  const lock = new pg.Client({ connectionString: inDatabase(adminUrl, 'postgres') });
  await lock.connect();
  const client = new pg.Client({ connectionString: adminUrl });
  try {
    await lock.query('SELECT pg_advisory_lock(hashtext($1))', ['dip-ledger:bootstrap-roles']);
    await client.connect();
    const db = (await client.query<{ db: string }>('SELECT current_database() AS db')).rows[0]!.db;
    await ensureRole(
      client,
      OWNER_ROLE,
      owner.password,
      'NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB',
    );
    await ensureRole(
      client,
      APP_ROLE,
      app.password,
      'NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOINHERIT',
    );
    const quotedDb = client.escapeIdentifier(db);
    await client.query(`GRANT CONNECT, CREATE ON DATABASE ${quotedDb} TO ${OWNER_ROLE}`);
    await client.query(`GRANT CONNECT ON DATABASE ${quotedDb} TO ${APP_ROLE}`);
    await client.query(`ALTER SCHEMA public OWNER TO ${OWNER_ROLE}`);
    await client.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${APP_ROLE}`);
    // ADR 0031, ADR 0032, ADR 0034. The migrations grant to these, so they exist even where nothing connects as them.
    const attributes = 'NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOINHERIT';
    for (const [role, url] of [
      [CONSOLE_ROLE, consoleUrl],
      [KEYS_ROLE, keysUrl],
      [SAMPLE_ERASER_ROLE, eraserUrl],
    ] as const) {
      if (url) await ensureRole(client, role, parseRoleUrl(url, role).password, attributes);
      else if (!(await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount)
        await client.query(`CREATE ROLE ${role} NOLOGIN ${attributes}`);
      await client.query(`GRANT CONNECT ON DATABASE ${quotedDb} TO ${role}`);
      await client.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
    }
    if (replicationUrl) {
      // ADR 0003: REPLICATION to stream changes, BYPASSRLS so the initial copy sees every tenant's
      // rows (FORCE RLS would hide them all). Which rows reach which device is decided by the sync
      // config and the JWT the API signs, not by this role. SELECT is granted per published table.
      const replication = parseRoleUrl(replicationUrl, REPLICATION_ROLE);
      await ensureRole(
        client,
        REPLICATION_ROLE,
        replication.password,
        'NOSUPERUSER REPLICATION BYPASSRLS NOCREATEROLE NOCREATEDB NOINHERIT',
      );
      await client.query(`GRANT CONNECT ON DATABASE ${quotedDb} TO ${REPLICATION_ROLE}`);
      await client.query(`GRANT USAGE ON SCHEMA public TO ${REPLICATION_ROLE}`);
    }
    if (syncStorageUrl) {
      // PowerSync's bucket storage: its own database, owned by its own role, holding no tenant table.
      const storage = parseRoleUrl(syncStorageUrl, SYNC_STORAGE_ROLE);
      const storageDb = decodeURIComponent(new URL(syncStorageUrl).pathname.slice(1));
      if (!storageDb || storageDb === db) {
        throw new Error('The PowerSync storage URL must name its own database.');
      }
      await ensureRole(
        client,
        SYNC_STORAGE_ROLE,
        storage.password,
        'NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB',
      );
      const found = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [storageDb]);
      if (!found.rowCount) {
        await client.query(
          `CREATE DATABASE ${client.escapeIdentifier(storageDb)} OWNER ${SYNC_STORAGE_ROLE}`,
        );
      }
    }
    // Databases migrated before these roles existed keep their migration history in a schema the
    // superuser owns; hand it to app_owner so migrations carry on from where they were.
    await client.query(`
      DO $$
      DECLARE t record;
      BEGIN
        IF EXISTS (SELECT FROM pg_namespace WHERE nspname = 'drizzle') THEN
          ALTER SCHEMA drizzle OWNER TO ${OWNER_ROLE};
          FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'drizzle' LOOP
            EXECUTE format('ALTER TABLE drizzle.%I OWNER TO ${OWNER_ROLE}', t.tablename);
          END LOOP;
        END IF;
      END $$`);
  } finally {
    await client.end();
    // Ending the session releases its advisory lock.
    await lock.end();
  }
}

function inDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

async function ensureRole(client: pg.Client, role: string, password: string, attributes: string) {
  const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
  const verb = exists.rowCount ? 'ALTER' : 'CREATE';
  // Passwords can't be bound as parameters in role DDL, so quote them as literals.
  await client.query(
    `${verb} ROLE ${role} LOGIN ${attributes} PASSWORD ${client.escapeLiteral(password)}`,
  );
}

function parseRoleUrl(url: string, expectedRole: string): { password: string } {
  const parsed = new URL(url);
  const user = decodeURIComponent(parsed.username);
  if (user !== expectedRole) {
    throw new Error(`Expected the ${expectedRole} role in this database URL, got "${user}".`);
  }
  const password = decodeURIComponent(parsed.password);
  if (!password) throw new Error(`The ${expectedRole} database URL has no password.`);
  return { password };
}
