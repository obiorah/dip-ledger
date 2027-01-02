// The generic isolation battery run against every tenant table (PLT-01). It returns the failures it
// finds rather than asserting, so the suite can also prove it catches a badly protected table.
import { randomUUID } from 'node:crypto';
import { sql, type SQL, type TenantDatabase } from '@dip-ledger/db';
import { withClient } from '@dip-ledger/db/testing';
import type { TableFixture, TenantRefs } from './fixtures.js';

export interface BatteryContext {
  /** app_user, through withTenant: the only way the app queries. */
  db: TenantDatabase;
  /** app_user without withTenant, to prove a missing tenant context sees nothing. */
  appUrl: string;
  /** Superuser, for setup and for checking what really happened. */
  adminUrl: string;
  tenantA: string;
  tenantB: string;
  /** Rows each tenant's fixtures point at (createRefs). */
  refs: Record<string, TenantRefs>;
}

export interface TableRef {
  schema: string;
  name: string;
}

const RLS_VIOLATION = '42501'; // insufficient_privilege: "new row violates row-level security policy"

export async function isolationFailures(
  ctx: BatteryContext,
  table: TableRef,
  fixture: TableFixture,
): Promise<string[]> {
  const failures: string[] = [];
  const { tenantA: a, tenantB: b } = ctx;
  const target = sql`${sql.identifier(table.schema)}.${sql.identifier(table.name)}`;
  const column = sql.identifier(fixture.column);
  const isRoot = fixture.column === 'id';

  if (!isRoot) {
    await withClient(ctx.adminUrl, async (admin) => {
      for (const tenantId of [a, b]) {
        await insertRow(admin, table, fixture.values(tenantId, ctx.refs[tenantId]));
      }
    });
  }
  const countFor = (tenantId: string) =>
    withClient(ctx.adminUrl, async (admin) => {
      const result = await admin.query(
        `SELECT count(*)::int AS n FROM ${quote(table)} WHERE ${fixture.column} = $1`,
        [tenantId],
      );
      return (result.rows[0] as { n: number }).n;
    });
  const bRowsBefore = await countFor(b);

  // Reads: each tenant sees its own rows and nothing else.
  for (const [self, other] of [
    [a, b],
    [b, a],
  ] as const) {
    const seen = await ctx.db.withTenant({ tenantId: self, userId: null }, async (tx) => {
      const result = await tx.execute(sql`SELECT ${column} AS owner FROM ${target}`);
      return result.rows.map((row) => String(row.owner));
    });
    if (seen.length === 0) failures.push(`select: tenant ${short(self)} can't see its own rows`);
    if (seen.includes(other))
      failures.push(`select: tenant ${short(self)} sees ${short(other)}'s rows`);
  }

  // Writes aimed at the other tenant's rows touch nothing. An append-only table refuses them outright.
  const update = () =>
    ctx.db.withTenant({ tenantId: a, userId: null }, (tx) =>
      tx.execute(sql`UPDATE ${target} SET ${column} = ${column} WHERE ${column} = ${b}`),
    );
  const remove = () =>
    ctx.db.withTenant({ tenantId: a, userId: null }, (tx) =>
      tx.execute(sql`DELETE FROM ${target} WHERE ${column} = ${b}`),
    );
  if (fixture.appendOnly) {
    failures.push(...(await expectRlsViolation('update on an append-only table', update)));
    failures.push(...(await expectRlsViolation('delete on an append-only table', remove)));
  } else {
    const updated = await update();
    if (updated.rowCount !== 0)
      failures.push(`update: changed ${updated.rowCount} of the other tenant's rows`);
    if (fixture.noDelete) {
      failures.push(...(await expectRlsViolation('delete on a table that never deletes', remove)));
    } else {
      const deleted = await remove();
      if (deleted.rowCount !== 0)
        failures.push(`delete: removed ${deleted.rowCount} of the other tenant's rows`);
    }
  }
  if ((await countFor(b)) !== bRowsBefore)
    failures.push(`delete: the other tenant's rows are gone`);

  // Writing a row into another tenant is refused, both as a new row and by moving one.
  const foreign = isRoot ? randomUUID() : b;
  failures.push(
    ...(await expectRlsViolation('insert into another tenant', () =>
      ctx.db.withTenant({ tenantId: a, userId: null }, (tx) =>
        tx.execute(insertSql(target, fixture.values(foreign, ctx.refs[foreign]))),
      ),
    )),
  );
  failures.push(
    ...(await expectRlsViolation('move a row to another tenant', () =>
      ctx.db.withTenant({ tenantId: a, userId: null }, (tx) =>
        tx.execute(sql`UPDATE ${target} SET ${column} = ${foreign} WHERE ${column} = ${a}`),
      ),
    )),
  );

  // No tenant set, or an empty one: nothing is visible (fail closed).
  await withClient(ctx.appUrl, async (app) => {
    const unset = await app.query(`SELECT count(*)::int AS n FROM ${quote(table)}`);
    if ((unset.rows[0] as { n: number }).n !== 0)
      failures.push('no tenant context: rows are visible');
    await app.query(`SELECT set_config('app.tenant_id', '', false)`);
    const empty = await app.query(`SELECT count(*)::int AS n FROM ${quote(table)}`);
    if ((empty.rows[0] as { n: number }).n !== 0)
      failures.push('empty tenant context: rows are visible');
  });

  return failures;
}

async function expectRlsViolation(what: string, run: () => Promise<unknown>): Promise<string[]> {
  try {
    await run();
    return [`${what}: was allowed`];
  } catch (error) {
    const code = findCode(error);
    return code === RLS_VIOLATION
      ? []
      : [`${what}: failed with ${code ?? String(error)}, not an RLS violation`];
  }
}

// Drizzle wraps driver errors; the Postgres code sits on the error or its cause.
function findCode(error: unknown): string | undefined {
  for (let e = error; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return undefined;
}

function insertSql(target: SQL, values: Record<string, unknown>): SQL {
  const columns = Object.keys(values).map((name) => sql.identifier(name));
  const params = Object.values(values).map((value) => sql`${value}`);
  return sql`INSERT INTO ${target} (${sql.join(columns, sql`, `)}) VALUES (${sql.join(params, sql`, `)})`;
}

export async function insertRow(
  client: { query: (text: string, values: unknown[]) => Promise<unknown> },
  table: TableRef,
  values: Record<string, unknown>,
) {
  const names = Object.keys(values);
  await client.query(
    `INSERT INTO ${quote(table)} (${names.map((n) => `"${n}"`).join(', ')})
     VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`,
    Object.values(values),
  );
}

function quote(table: TableRef): string {
  return `"${table.schema}"."${table.name}"`;
}

function short(id: string): string {
  return id.slice(0, 8);
}
