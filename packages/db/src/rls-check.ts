import type pg from 'pg';
import {
  APP_ROLE,
  CONSOLE_ROLE,
  KEYS_ROLE,
  REPLICATION_ROLE,
  SAMPLE_ERASER_ROLE,
  SYNC_PUBLICATION,
} from './migrate.js';

// Rules enforced here are docs/ARCHITECTURE.md "Tenancy and security rules" 1, 2 and 4 (PLT-01, PLT-02).
// CI runs this against a freshly migrated database and fails on any finding.

/** The tenant root: isolated by its own `id` rather than a tenant_id column. */
export const TENANT_ROOT = 'tenants';

/**
 * Tables that hold no tenant data, each with the reason. Adding one is a reviewed decision:
 * a platform table here is readable by every tenant's requests unless its grants say otherwise.
 */
export const NON_TENANT_TABLES: ReadonlyMap<string, string> = new Map<string, string>([
  [
    'users',
    'Identity (Better Auth). One login spans every tenant the person belongs to (PLT-08), and sign-in finds the user before any tenant is known. Tenant code reaches users only through memberships.',
  ],
  [
    'sessions',
    'Identity (Better Auth). A session names its active tenant; it belongs to no tenant.',
  ],
  ['accounts', 'Identity (Better Auth): password hashes and provider links of a user.'],
  [
    'marketing_answers',
    "NFR-08: a person's answers about offers, with the words shown. It goes with the person, whatever business they are in.",
  ],
  ['verifications', 'Identity (Better Auth): short-lived sign-in codes and reset tokens.'],
  [
    'signups',
    'Sign-ups waiting for their emailed code (ONB-01): no tenant exists yet. Only the sign-up service reads them.',
  ],
  [
    'signup_codes',
    'When a sign-up code went to which address (ONB-01), to limit sending. No tenant exists yet.',
  ],
  ['plans', 'Platform plan catalogue (BIL-01). app_user may only read it.'],
  [
    'plan_rollouts',
    'New plan versions and moves by the platform admin (ADM-05, ADM-10), which the worker carries out for each business. app_user may only read it.',
  ],
  [
    'announcements',
    'What Dip Ledger tells the businesses (ADM-08): written in the console. app_user may only read it.',
  ],
  [
    'privacy_requests',
    'What people asked Dip Ledger about their personal data (NFR-08). Only the platform console reaches it; app_user may not read it.',
  ],
  ['plan_versions', 'Platform plan catalogue (BIL-01). app_user may only read it.'],
  ['plan_version_features', 'Platform plan catalogue (BIL-12). app_user may only read it.'],
  ['plan_version_limits', 'Platform plan catalogue (BIL-12). app_user may only read it.'],
  ['addons', 'Platform add-on catalogue (BIL-13). app_user may only read it.'],
  ['addon_versions', 'Platform add-on catalogue (BIL-13). app_user may only read it.'],
  ['addon_version_plans', 'Platform add-on catalogue (BIL-13). app_user may only read it.'],
  ['addon_version_features', 'Platform add-on catalogue (BIL-13). app_user may only read it.'],
  [
    'addon_version_limits',
    'Platform add-on catalogue (BIL-13, ADM-12). app_user may only read it.',
  ],
  [
    'platform_ai_cap_versions',
    'Platform-wide AI monthly cap (ADM-12), one value for every tenant. app_user may only read it.',
  ],
  ['min_app_versions', 'Minimum station app version (DEV-12, ADM-09). app_user may only read it.'],
  [
    'vat_rates',
    'The Nigerian VAT rate with its start date (BR-MRT-06), one value for every tenant. app_user may only read it.',
  ],
  [
    'platform_settings',
    "Dip Ledger's own details for invoices and checkout (ADM-09), the same for every tenant. app_user may only read it.",
  ],
  [
    'coupons',
    'The coupons the platform gives out (BIL-09), the same for every business. app_user may read them and count one more redemption, which a trigger and a check hold to the maximum.',
  ],
  [
    'billing_schedule',
    "When the worker must next look at which business's subscription (BIL-04, BIL-05): an id and a time, no business data. The worker has to find due work before it can set a tenant.",
  ],
  [
    'first_steps',
    'ONB-08: a random id for a business that signed up, and the names of the steps told to PostHog under it; no business data. The worker has to find what is due before it can set a tenant.',
  ],
  [
    'sample_removals',
    'ONB-05, ADR 0034: the ids of samples that wait to be erased, and who asked; no business data. The worker has to find them before it can set a tenant, and their files outlive the business by a moment.',
  ],
  [
    'sample_tenants',
    'ONB-05, ADR 0034: which businesses are made of sample data, ids only. The policies and the append-only trigger ask it for any role. app_user may add a row, in the transaction that makes the business, and nothing else.',
  ],
  [
    'billing_invoice_counter',
    'The last invoice number given out (BIL-07). One series for the whole platform, so it belongs to no tenant; a trigger lets it go up by one and nothing else.',
  ],
  ['platform_admins', "Platform admins' accounts (ADM-01). app_user has no access."],
  ['platform_admin_sessions', "Platform admins' sessions (ADM-01). app_user has no access."],
  ['platform_admin_accounts', "Platform admins' passwords (ADM-01). app_user has no access."],
  [
    'platform_admin_verifications',
    'Sign-ins to the console waiting for their code (ADM-01). app_user has no access.',
  ],
  [
    'platform_admin_two_factors',
    "Platform admins' second factor, encrypted (ADM-01). app_user has no access.",
  ],
  [
    'provider_settings',
    "ADM-09, ADR 0032: the platform's own Paystack and ZeptoMail settings, the secrets encrypted. app_user has no access, and app_console cannot read a secret.",
  ],
  [
    'provider_status',
    'ADM-09: when Paystack and the mail server were last heard from. app_user has no access.',
  ],
  [
    'platform_admin_log',
    "The console's audit log (ADR 0031). app_user may add to it, in the transaction of what an admin does to a tenant, and not read it.",
  ],
]);

/** ADR 0031: a platform admin's account. app_user has no right of any kind on these. */
export const ADMIN_ONLY_TABLES = [
  'platform_admins',
  'platform_admin_sessions',
  'platform_admin_accounts',
  'platform_admin_verifications',
  'platform_admin_two_factors',
  'provider_settings',
  'provider_status',
  'privacy_requests',
];

const COUNT = ['tenant_id'];
/**
 * ADR 0031, ADM-02, ADM-03: every column of a tenant's tables the platform console may read, and nothing it may
 * write. With tenant_id alone it can count rows and see no value in them. A new column is a reviewed decision.
 */
export const CONSOLE_READS: Readonly<Record<string, readonly string[]>> = {
  tenants: ['id', 'name', 'rc_number', 'planned_stations', 'created_at'],
  subscriptions: [
    'id',
    'tenant_id',
    'plan_version_id',
    'status',
    'trial_ends_at',
    'current_period_started_at',
    'current_period_ends_at',
    'billing_interval',
    'paid_stations',
    'anchor_day',
    'next_plan_version_id',
    'next_interval',
    'cancel_at_period_end',
    'suspended_at',
    'suspended_reason',
    'created_at',
  ],
  subscription_addons: [
    'tenant_id',
    'addon_version_id',
    'status',
    'started_at',
    'current_period_started_at',
    'ends_at',
  ],
  // ADM-12: which AI cap counts for a business hangs on the day it was told.
  addon_change_notices: ['tenant_id', 'ai_cap_version_id', 'noticed_at'],
  stations: [
    'id',
    'tenant_id',
    'name',
    'code',
    'address',
    'state',
    'lga',
    'nmdpra_licence_no',
    'archived_at',
    'created_at',
  ],
  // Who the owners and the managers are, to reach them, and how many people there are.
  memberships: ['id', 'tenant_id', 'user_id', 'deactivated_at'],
  role_assignments: ['tenant_id', 'membership_id', 'role', 'station_id', 'revoked_at'],
  devices: ['tenant_id', 'revoked_at'],
  // How much it is used: rows counted, no value.
  shifts: COUNT,
  mart_sales: COUNT,
  fuel_sales: COUNT,
  // When somebody last did anything; not who, nor what.
  audit_log: ['tenant_id', 'server_at'],
  // What the business owes and paid Dip Ledger. No authorisation code and no payment link.
  billing_bills: [
    'id',
    'tenant_id',
    'kind',
    'status',
    'terms',
    'lines',
    'net_kobo',
    'vat_rate_bp',
    'vat_kobo',
    'total_kobo',
    'due_at',
    'by_transfer',
    'paid_at',
    'created_at',
  ],
  billing_payments: [
    'id',
    'tenant_id',
    'bill_id',
    'reference',
    'method',
    'status',
    'amount_kobo',
    'channel',
    'failure',
    'surplus',
    'started_at',
    'settled_at',
  ],
  billing_invoices: [
    'id',
    'tenant_id',
    'number',
    'bill_id',
    'lines',
    'net_kobo',
    'vat_kobo',
    'total_kobo',
    'period_starts_at',
    'period_ends_at',
    'paid_at',
  ],
  billing_coupons: ['tenant_id', 'coupon_id', 'code', 'months_left', 'applied_at'],
  station_licences: [
    'id',
    'tenant_id',
    'station_id',
    'object_path',
    'content_type',
    'size_bytes',
    'status',
    'reason',
    'uploaded_at',
    'decided_at',
  ],
  // ADM-05, ADM-10: who is waiting for which change.
  scheduled_plan_changes: ['tenant_id', 'rollout_seq', 'to_version_id', 'status', 'applies_from'],
  // ADM-06: whether support may look, and until when.
  support_grants: ['id', 'tenant_id', 'access', 'expires_at', 'ended_at'],
  tenant_overrides: [
    'id',
    'tenant_id',
    'kind',
    'key',
    'value',
    'reason',
    'expires_at',
    'created_at',
    'ended_at',
  ],
};
/** Identity, not a tenant's table: names and how to reach people. No password, session or device. */
const CONSOLE_USER_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  users: ['id', 'name', 'email', 'phone', 'whatsapp'],
  // ADM-02: who said yes to offers, and when. The words shown stay with the answer.
  marketing_answers: ['seq', 'user_id', 'agreed', 'answered_at'],
};
export const CONSOLE_POLICY = 'console_read';
/** ONB-05 (ADR 0034): the console sees no sample. */
export const NO_SAMPLES_POLICY = 'console_no_samples';

/** Platform tables app_user may read but never change. */
export const READ_ONLY_TABLES = [
  'plans',
  'plan_versions',
  'plan_rollouts',
  'plan_version_features',
  'plan_version_limits',
  'addons',
  'addon_versions',
  'addon_version_plans',
  'addon_version_features',
  'addon_version_limits',
  'platform_ai_cap_versions',
  'min_app_versions',
  'vat_rates',
  'platform_settings',
  'announcements',
];

/** Append-only tables (ARCHITECTURE rule 6, PLT-12): no UPDATE, DELETE or TRUNCATE for app_user. */
export const APPEND_ONLY_TABLES = [
  'plan_rollouts',
  'audit_log',
  'platform_ai_cap_versions',
  'min_app_versions',
  'device_entitlement_syncs',
  'meter_resets',
  'pump_service_events',
  'prices',
  'notifications',
  'notification_reads',
  'vat_rates',
  'mart_sales',
  'mart_sale_lines',
  'mart_sale_payments',
  'mart_sale_voids',
  'mart_returns',
  'mart_return_lines',
  'till_closings',
  'till_terminal_totals',
  'till_decisions',
  'stock_ledger',
  'goods_receipt_lines',
  'stock_count_items',
  'stock_count_entries',
  'stock_count_lines',
  'stock_adjustment_settings',
  'sync_attention_dealt',
  'pin_approvals',
  'legal_acceptances',
  'pin_approval_denials',
  'expense_settings',
  'expense_decisions',
  'expense_cash_changes',
  'billing_invoices',
  'billing_events',
  'platform_admin_log',
  'marketing_answers',
];

/**
 * The only policies allowed besides tenant_isolation, each read-only and each active only when no
 * tenant is set, so they never widen what a request inside a tenant can see.
 */
export interface AllowedPolicy {
  table: string;
  name: string;
  /** USING, exactly as Postgres prints it back in pg_policies.qual. */
  using: string;
  reason: string;
}

const NO_TENANT = `(NULLIF(current_setting('app.tenant_id'::text, true), ''::text) IS NULL)`;
const CURRENT_USER_ID = `(NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid`;

export const ALLOWED_POLICIES: readonly AllowedPolicy[] = [
  {
    table: 'memberships',
    name: 'own_memberships',
    using: `(${NO_TENANT} AND (deactivated_at IS NULL) AND (user_id = ${CURRENT_USER_ID}))`,
    reason:
      'PLT-08 / ROLE-06: before choosing a tenant, a user lists their own active memberships.',
  },
  {
    table: 'tenants',
    name: 'member_tenants',
    using: `(${NO_TENANT} AND (id IN ( SELECT m.tenant_id
   FROM memberships m
  WHERE ((m.user_id = ${CURRENT_USER_ID}) AND (m.deactivated_at IS NULL)))))`,
    reason: 'PLT-08 / ROLE-06: the tenant switcher shows the tenants the user belongs to.',
  },
  {
    table: 'device_registrations',
    name: 'registration_code_lookup',
    using: `(${NO_TENANT} AND (code_hash = NULLIF(current_setting('app.device_code_hash'::text, true), ''::text)))`,
    reason:
      'DEV-01: a new device knows only its code, so the API finds the one registration with that ' +
      'code hash (TenantDatabase.tenantForRegistrationCode) before it knows the tenant.',
  },
];

export const POLICY_NAME = 'tenant_isolation';
/** ADR 0034: what the role that erases samples may see. */
export const ERASER_POLICY = 'samples_only';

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
    // ADR 0034: without this one the role that erases samples would see the rows of a real business.
    const eraser = tablePolicies.find((p) => p.policyname === ERASER_POLICY);
    if (
      eraser?.permissive !== 'RESTRICTIVE' ||
      eraser.cmd !== 'ALL' ||
      eraser.roles.join() !== SAMPLE_ERASER_ROLE ||
      eraser.qual !== `app_private.is_sample(${column})` ||
      eraser.with_check !== 'false'
    )
      problems.push(
        `${label}: the ${ERASER_POLICY} policy is missing or changed (make the table with enable_tenant_rls)`,
      );
    if (table.name in CONSOLE_READS) {
      const hidden = tablePolicies.find((p) => p.policyname === NO_SAMPLES_POLICY);
      if (
        hidden?.permissive !== 'RESTRICTIVE' ||
        hidden.cmd !== 'SELECT' ||
        hidden.roles.join() !== CONSOLE_ROLE ||
        !hidden.qual?.includes(`${column} IN ( SELECT s.tenant_id`) ||
        !hidden.qual.startsWith('(NOT ')
      )
        problems.push(
          `${label}: the ${NO_SAMPLES_POLICY} policy is missing or changed (open the table with console_may_read)`,
        );
    }
    // Permissive policies are OR-ed together, so any other one could widen access. Only the
    // reviewed ones in ALLOWED_POLICIES may exist, exactly as written there.
    // Restrictive policies only narrow it and are allowed.
    for (const other of tablePolicies) {
      if (other.policyname === POLICY_NAME || other.permissive !== 'PERMISSIVE') continue;
      // ADR 0031: for the console's role alone, which consoleRoleProblems holds to its columns.
      if (
        other.policyname === CONSOLE_POLICY &&
        table.name in CONSOLE_READS &&
        other.cmd === 'SELECT' &&
        other.roles.join() === CONSOLE_ROLE
      )
        continue;
      const allowed = ALLOWED_POLICIES.find(
        (p) => p.table === table.name && p.name === other.policyname,
      );
      if (!allowed) {
        problems.push(`${label}: extra permissive policy ${other.policyname} would widen access`);
        continue;
      }
      if (other.cmd !== 'SELECT') {
        problems.push(`${label}: policy ${other.policyname} must be FOR SELECT only`);
      }
      if (other.roles.join() !== 'public') {
        problems.push(`${label}: policy ${other.policyname} must apply to PUBLIC`);
      }
      if (other.qual !== allowed.using) {
        problems.push(`${label}: policy ${other.policyname} USING is ${other.qual}`);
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

  const appRole = options.appRole ?? APP_ROLE;
  problems.push(...(await appRoleAttributeProblems(client, appRole)));
  problems.push(...(await privilegeProblems(client, appRole)));
  problems.push(...(await replicationRoleProblems(client)));
  problems.push(...(await consoleRoleProblems(client, [...tenantScoped])));
  problems.push(...(await keysRoleProblems(client)));
  problems.push(...(await eraserRoleProblems(client, [...tenantScoped])));
  return problems;
}

/**
 * DEV-02, ADR 0003: PowerSync's replication role bypasses RLS, so it must be able to read only the
 * tables in the powersync publication and change nothing. Skipped where PowerSync isn't set up.
 */
export async function replicationRoleProblems(client: pg.Pool | pg.Client): Promise<string[]> {
  const role = await client.query<{ rolsuper: boolean }>(
    `SELECT rolsuper FROM pg_roles WHERE rolname = $1`,
    [REPLICATION_ROLE],
  );
  if (role.rowCount === 0) return [];
  const problems: string[] = [];
  if (role.rows[0]!.rolsuper) problems.push(`${REPLICATION_ROLE}: must not be a superuser`);
  const { rows } = await client.query<{ name: string; published: boolean; privilege: string }>(
    `SELECT c.relname AS name,
            EXISTS (SELECT 1 FROM pg_publication_tables p
                     WHERE p.pubname = $2 AND p.schemaname = n.nspname AND p.tablename = c.relname) AS published,
            priv.privilege
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS priv(privilege)
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v')
        AND has_table_privilege($1, c.oid, priv.privilege)`,
    [REPLICATION_ROLE, SYNC_PUBLICATION],
  );
  for (const row of rows) {
    if (row.privilege !== 'SELECT') {
      problems.push(`${row.name}: ${REPLICATION_ROLE} has ${row.privilege}`);
    } else if (!row.published) {
      problems.push(`${row.name}: ${REPLICATION_ROLE} can read a table not in the publication`);
    }
  }
  return problems;
}

/** ADR 0031: the console's role reads exactly CONSOLE_READS of the tenants' tables and changes none of them. */
async function consoleRoleProblems(
  client: pg.Pool | pg.Client,
  tenantTables: readonly string[],
): Promise<string[]> {
  const problems = await appRoleAttributeProblems(client, CONSOLE_ROLE);
  if (problems.length > 0) return problems;
  const { rows } = await client.query<{
    table_name: string;
    readable: string[];
    writes: string[];
  }>(
    `SELECT c.relname AS table_name,
            ARRAY(SELECT a.attname::text FROM pg_attribute a
                   WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                     AND has_column_privilege($1, c.oid, a.attnum, 'SELECT')) AS readable,
            ARRAY(SELECT p FROM unnest(ARRAY['INSERT', 'UPDATE', 'REFERENCES']) p
                   WHERE has_any_column_privilege($1, c.oid, p))
              || ARRAY(SELECT p FROM unnest(ARRAY['DELETE', 'TRUNCATE']) p
                        WHERE has_table_privilege($1, c.oid, p)) AS writes
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`,
    [CONSOLE_ROLE],
  );
  for (const row of rows) {
    const scoped = tenantTables.includes(row.table_name);
    const allowed =
      CONSOLE_USER_COLUMNS[row.table_name] ??
      (scoped
        ? (CONSOLE_READS[row.table_name] ?? [])
        : ['accounts', 'sessions', 'verifications', 'signups', 'signup_codes'].includes(
              row.table_name,
            )
          ? []
          : null);
    if (!allowed) continue;
    const extra = row.readable.filter((column) => !allowed.includes(column));
    if (extra.length > 0)
      problems.push(`${row.table_name}: ${CONSOLE_ROLE} can read ${extra.join(', ')}`);
    const missing = allowed.filter((column) => !row.readable.includes(column));
    if (missing.length > 0)
      problems.push(`${row.table_name}: ${CONSOLE_ROLE} cannot read ${missing.join(', ')}`);
    if (row.writes.length > 0)
      problems.push(`${row.table_name}: ${CONSOLE_ROLE} has ${row.writes.join(', ')}`);
  }
  return problems;
}

/** ADR 0032: app_keys reads the provider settings and nothing else; the console writes a secret it cannot read. */
async function keysRoleProblems(client: pg.Pool | pg.Client): Promise<string[]> {
  const problems = await appRoleAttributeProblems(client, KEYS_ROLE);
  if (problems.length > 0) return problems;
  const { rows } = await client.query<{ name: string }>(
    `SELECT c.relname AS name
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND c.relname NOT IN ('provider_settings', 'provider_status')
        AND (has_any_column_privilege($1, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
             OR has_table_privilege($1, c.oid, 'DELETE, TRUNCATE'))`,
    [KEYS_ROLE],
  );
  problems.push(...rows.map(({ name }) => `${name}: ${KEYS_ROLE} has access`));
  const { rows: secret } = await client.query<{ readable: boolean | null }>(
    `SELECT has_column_privilege($1, to_regclass('provider_settings'), 'secret_encrypted', 'SELECT') AS readable`,
    [CONSOLE_ROLE],
  );
  if (secret[0]?.readable)
    problems.push(`provider_settings: ${CONSOLE_ROLE} can read secret_encrypted`);
  return problems;
}

/** ADR 0034: the eraser reads and deletes in the tenants' tables, and can add, change or read nothing else. */
async function eraserRoleProblems(
  client: pg.Pool | pg.Client,
  tenantTables: readonly string[],
): Promise<string[]> {
  const problems = await appRoleAttributeProblems(client, SAMPLE_ERASER_ROLE);
  if (problems.length > 0) return problems;
  const { rows } = await client.query<{
    name: string;
    names_tenant: boolean;
    reads: string[];
    writes: string[];
  }>(
    `SELECT c.relname AS name,
            EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id'
                       AND NOT a.attisdropped) AS names_tenant,
            ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0
                     AND NOT a.attisdropped AND has_column_privilege($1, c.oid, a.attnum, 'SELECT')) AS reads,
            ARRAY(SELECT a.attname || ' ' || p FROM pg_attribute a, unnest(ARRAY['INSERT', 'UPDATE']) p
                   WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                     AND has_column_privilege($1, c.oid, a.attnum, p))
              || ARRAY(SELECT p FROM unnest(ARRAY['DELETE', 'TRUNCATE']) p
                        WHERE has_table_privilege($1, c.oid, p)) AS writes
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`,
    [SAMPLE_ERASER_ROLE],
  );
  for (const { name, names_tenant, reads, writes } of rows) {
    const scoped = tenantTables.includes(name);
    const expected = [
      ...(name === TENANT_ROOT ? ['id UPDATE'] : []),
      ...(scoped ? ['DELETE'] : []),
    ];
    if (writes.join() !== expected.join())
      problems.push(`${name}: ${SAMPLE_ERASER_ROLE} has ${writes.join(', ') || 'no DELETE'}`);
    if (scoped || name === 'sample_tenants') continue;
    // It must be able to see that nothing is left in any table that names a business.
    if (reads.join() !== (names_tenant ? 'tenant_id' : ''))
      problems.push(
        `${name}: ${SAMPLE_ERASER_ROLE} can read ${reads.join(', ') || 'no tenant_id'}`,
      );
  }
  return problems;
}

/** PLT-12 and BIL-01: what app_user may not do to append-only and platform tables. */
async function privilegeProblems(client: pg.Pool | pg.Client, appRole: string): Promise<string[]> {
  const problems: string[] = [];
  const role = await client.query(`SELECT 1 FROM pg_roles WHERE rolname = $1`, [appRole]);
  if (role.rowCount === 0) return problems; // reported by appRoleAttributeProblems
  const checks = [
    ...APPEND_ONLY_TABLES.map((table) => ({ table, denied: ['UPDATE', 'DELETE', 'TRUNCATE'] })),
    ...ADMIN_ONLY_TABLES.map((table) => ({
      table,
      denied: ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'],
    })),
    { table: 'platform_admin_log', denied: ['SELECT'] },
    ...READ_ONLY_TABLES.map((table) => ({
      table,
      denied: ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'],
    })),
  ];
  for (const { table, denied } of checks) {
    const exists = await client.query(`SELECT to_regclass($1) AS oid`, [table]);
    if ((exists.rows[0] as { oid: string | null }).oid === null) {
      problems.push(`${table}: listed in rls-check.ts but missing from the database`);
      continue;
    }
    for (const privilege of denied) {
      const { rows } = await client.query<{ granted: boolean }>(
        `SELECT has_table_privilege($1, $2, $3) AS granted`,
        [appRole, table, privilege],
      );
      if (rows[0]?.granted) problems.push(`${table}: ${appRole} has ${privilege}`);
    }
  }
  for (const table of APPEND_ONLY_TABLES) {
    const { rows } = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_trigger t
        WHERE t.tgrelid = to_regclass($1) AND NOT t.tgisinternal
          AND t.tgfoid = to_regproc('app_private.refuse_change')`,
      [table],
    );
    if ((rows[0]?.n ?? 0) < 2) {
      problems.push(`${table}: needs the refuse_change triggers for UPDATE/DELETE and TRUNCATE`);
    }
  }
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
