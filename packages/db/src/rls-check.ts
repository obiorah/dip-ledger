import type pg from 'pg';
import { APP_ROLE } from './migrate.js';

// Rules enforced here are docs/ARCHITECTURE.md "Tenancy and security rules" 1, 2 and 4 (PLT-01, PLT-02).
// CI runs this against a freshly migrated database and fails on any finding.

/** The tenant root: isolated by its own `id` rather than a tenant_id column. */
export const TENANT_ROOT = 'tenants';

/**
 * Tables that hold no tenant data, each with the reason. Adding one is a reviewed decision:
 * a platform table here is readable by every tenant's requests unless its grants say otherwise.
 */
export const NON_TENANT_TABLES: ReadonlyMap<string, string> = new Map<string, string>([]);

export const POLICY_NAME = 'tenant_isolation';

/** The policy expression every tenant table must use, as Postgres prints it back. */
export function expectedPolicyExpression(column: string): string {
  return `(${column} = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)`;
}

// Schemas the migrations create for their own use; app_user has no access to either.
const INTERNAL_SCHEMAS = ['pg_catalog', 'information_schema', 'pg_toast', 'drizzle', 'app_private'];

interface TableRow {
  name: string;
  kind: string;
  rls: boolean;
  force_rls: boolean;
  security_invoker: boolean;
}
interface ColumnRow {
  table_name: string;
  type: string;
  not_null: boolean;
}
interface PolicyRow {
  table_name: string;
  policyname: string;
  permissive: string;
  roles: string[];
  cmd: string;
  qual: string | null;
  with_check: string | null;
}
interface ForeignKeyRow {
  name: string;
  from_table: string;
  to_table: string;
  from_columns: string[];
  to_columns: string[];
}

/** Returns one line per problem; an empty list means every rule holds. */
export async function checkRls(
  client: pg.Pool | pg.Client,
  options: { appRole?: string } = {},
): Promise<string[]> {
  const problems: string[] = [];

  const tables = (
    await client.query<TableRow>(
      `SELECT CASE WHEN n.nspname = 'public' THEN c.relname ELSE n.nspname || '.' || c.relname END AS name,
              c.relkind AS kind, c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls,
              coalesce('security_invoker=true' = ANY(c.reloptions), false)
                OR coalesce('security_invoker=on' = ANY(c.reloptions), false) AS security_invoker
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
          AND NOT c.relispartition
          AND n.nspname <> ALL($1) AND n.nspname NOT LIKE 'pg_temp%' AND n.nspname NOT LIKE 'pg_toast%'
        ORDER BY 2`,
      [INTERNAL_SCHEMAS],
    )
  ).rows;

  const tenantColumns = new Map(
    (
      await client.query<ColumnRow>(
        `SELECT CASE WHEN n.nspname = 'public' THEN c.relname ELSE n.nspname || '.' || c.relname END AS table_name,
                format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS not_null
           FROM pg_attribute a
           JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE a.attname = 'tenant_id' AND a.attnum > 0 AND NOT a.attisdropped
            AND n.nspname <> ALL($1)`,
        [INTERNAL_SCHEMAS],
      )
    ).rows.map((row) => [row.table_name, row]),
  );

  const policies = (
    await client.query<PolicyRow>(
      `SELECT CASE WHEN schemaname = 'public' THEN tablename ELSE schemaname || '.' || tablename END AS table_name,
              policyname, permissive, roles::text[] AS roles, cmd, qual, with_check
         FROM pg_policies WHERE schemaname <> ALL($1)`,
      [INTERNAL_SCHEMAS],
    )
  ).rows;

  const tenantScoped = new Set<string>();
  if (!tables.some((table) => table.name === TENANT_ROOT)) {
    problems.push(
      `${TENANT_ROOT}: the tenant root table is missing (has the database been migrated?)`,
    );
  }

  for (const table of tables) {
    const label = `${table.name}`;
    if (NON_TENANT_TABLES.has(table.name)) continue;

    if (table.kind === 'v') {
      // A view runs with its owner's rights unless security_invoker is on, which skips RLS.
      if (!table.security_invoker) problems.push(`${label}: view must set security_invoker = true`);
      continue;
    }
    if (table.kind === 'm') {
      problems.push(
        `${label}: materialized views can't have RLS; list it in NON_TENANT_TABLES or drop it`,
      );
      continue;
    }
    if (table.kind === 'f') {
      problems.push(`${label}: foreign tables are not allowed`);
      continue;
    }

    const isRoot = table.name === TENANT_ROOT;
    const column = isRoot ? 'id' : 'tenant_id';
    tenantScoped.add(table.name);

    if (!isRoot) {
      const tenantId = tenantColumns.get(table.name);
      if (!tenantId) {
        problems.push(
          `${label}: has no tenant_id column (add one, or list the table in NON_TENANT_TABLES with a reason)`,
        );
        continue;
      }
      if (tenantId.type !== 'uuid')
        problems.push(`${label}: tenant_id is ${tenantId.type}, not uuid`);
      if (!tenantId.not_null) problems.push(`${label}: tenant_id is nullable`);
    }

    if (!table.rls) problems.push(`${label}: row-level security is not enabled`);
    if (!table.force_rls) problems.push(`${label}: row-level security is not forced`);

    const tablePolicies = policies.filter((p) => p.table_name === table.name);
    const policy = tablePolicies.find((p) => p.policyname === POLICY_NAME);
    const expected = expectedPolicyExpression(column);
    if (!policy) {
      problems.push(`${label}: no ${POLICY_NAME} policy`);
    } else {
      if (policy.permissive !== 'PERMISSIVE')
        problems.push(`${label}: ${POLICY_NAME} must be permissive`);
      if (policy.cmd !== 'ALL') problems.push(`${label}: ${POLICY_NAME} must cover ALL commands`);
      if (policy.roles.join() !== 'public')
        problems.push(`${label}: ${POLICY_NAME} must apply to PUBLIC`);
      if (policy.qual !== expected)
        problems.push(`${label}: ${POLICY_NAME} USING is ${policy.qual}`);
      if (policy.with_check !== expected) {
        problems.push(`${label}: ${POLICY_NAME} WITH CHECK is ${policy.with_check}`);
      }
    }
    // Permissive policies are OR-ed together, so any other one could widen access.
    // Restrictive policies only narrow it and are allowed.
    for (const other of tablePolicies) {
      if (other.policyname !== POLICY_NAME && other.permissive === 'PERMISSIVE') {
        problems.push(`${label}: extra permissive policy ${other.policyname} would widen access`);
      }
    }
  }

  // Rule 4: a reference into a tenant table carries tenant_id, so a row can't point at another
  // tenant's row.
  const foreignKeys = (
    await client.query<ForeignKeyRow>(
      `SELECT con.conname AS name,
              CASE WHEN fn.nspname = 'public' THEN f.relname ELSE fn.nspname || '.' || f.relname END AS from_table,
              CASE WHEN tn.nspname = 'public' THEN t.relname ELSE tn.nspname || '.' || t.relname END AS to_table,
              ARRAY(SELECT a.attname::text FROM unnest(con.conkey) WITH ORDINALITY k(attnum, i)
                     JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum ORDER BY k.i) AS from_columns,
              ARRAY(SELECT a.attname::text FROM unnest(con.confkey) WITH ORDINALITY k(attnum, i)
                     JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum ORDER BY k.i) AS to_columns
         FROM pg_constraint con
         JOIN pg_class f ON f.oid = con.conrelid JOIN pg_namespace fn ON fn.oid = f.relnamespace
         JOIN pg_class t ON t.oid = con.confrelid JOIN pg_namespace tn ON tn.oid = t.relnamespace
        WHERE con.contype = 'f' AND fn.nspname <> ALL($1)`,
      [INTERNAL_SCHEMAS],
    )
  ).rows;

  for (const fk of foreignKeys) {
    if (!tenantScoped.has(fk.to_table)) continue;
    const target = fk.to_table === TENANT_ROOT ? 'id' : 'tenant_id';
    const index = fk.from_columns.indexOf('tenant_id');
    if (index === -1 || fk.to_columns[index] !== target) {
      problems.push(
        `${fk.from_table}: foreign key ${fk.name} to ${fk.to_table} must include tenant_id → ${target}`,
      );
    }
  }

  problems.push(...(await appRoleAttributeProblems(client, options.appRole ?? APP_ROLE)));
  return problems;
}

/** PLT-02: app_user exists and nothing lets it skip row-level security. */
async function appRoleAttributeProblems(
  client: pg.Pool | pg.Client,
  appRole: string,
): Promise<string[]> {
  const { rows } = await client.query<{
    rolsuper: boolean;
    rolbypassrls: boolean;
    rolcreaterole: boolean;
    member_of: string[];
    owned: number;
  }>(
    `SELECT r.rolsuper, r.rolbypassrls, r.rolcreaterole,
            ARRAY(SELECT g.rolname::text FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid
                   WHERE m.member = r.oid) AS member_of,
            (SELECT count(*)::int FROM pg_class c WHERE c.relowner = r.oid) AS owned
       FROM pg_roles r WHERE r.rolname = $1`,
    [appRole],
  );
  const role = rows[0];
  if (!role) return [`role ${appRole} does not exist`];
  const problems: string[] = [];
  if (role.rolsuper) problems.push(`${appRole} is a superuser`);
  if (role.rolbypassrls) problems.push(`${appRole} has BYPASSRLS`);
  if (role.rolcreaterole) problems.push(`${appRole} has CREATEROLE`);
  if (role.member_of.length > 0)
    problems.push(`${appRole} is a member of ${role.member_of.join(', ')}`);
  if (role.owned > 0) problems.push(`${appRole} owns ${role.owned} relation(s)`);
  return problems;
}
