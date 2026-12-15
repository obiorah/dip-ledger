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

export interface MigrateUrls {
  /** A superuser (or a role with CREATEROLE that owns the database). Used only to create the roles. */
  adminUrl?: string | undefined;
  /** Connects as app_owner. */
  ownerUrl: string;
  /** Connects as app_user. Only its password is read, to set the role up. */
  appUrl: string;
}

const migrationsFolder = fileURLToPath(new URL('../migrations', import.meta.url));

/**
 * Creates or updates the two roles (when an admin URL is given), then runs the checked-in SQL
 * migrations as app_owner. Safe to run again; concurrent runs wait on an advisory lock.
 */
export async function migrateDatabase(urls: MigrateUrls): Promise<void> {
  if (urls.adminUrl) await bootstrapRoles(urls);
  const pool = new pg.Pool({ connectionString: urls.ownerUrl, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder });
  } finally {
    await pool.end();
  }
}

async function bootstrapRoles({ adminUrl, ownerUrl, appUrl }: MigrateUrls): Promise<void> {
  const owner = parseRoleUrl(ownerUrl, OWNER_ROLE);
  const app = parseRoleUrl(appUrl, APP_ROLE);
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    // Roles are cluster-wide, so two databases migrating at once (parallel test runs) must not race.
    await client.query('SELECT pg_advisory_lock(hashtext($1))', ['dip-ledger:bootstrap-roles']);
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
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', ['dip-ledger:bootstrap-roles']);
    await client.end();
  }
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
