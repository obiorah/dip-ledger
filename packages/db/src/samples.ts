import pg from 'pg';
import { SAMPLE_ERASER_ROLE } from './migrate.js';
import { openPool } from './pool.js';
import { roleProblems } from './tenant.js';

/** What is left in a table after the erasure: the whole of it is rolled back, and somebody must look. */
export class SampleNotErased extends Error {}

/**
 * ONB-05 (ADR 0034): the connection that erases a sample business. Its role sees and deletes rows of samples only, by a
 * policy on every table and by the one exception of the append-only trigger.
 */
export interface SampleEraser {
  /**
   * Deletes every row of the sample, children first, in one transaction, and the business last. False when there is no such
   * sample (any more), also when the id is a real business's.
   */
  erase(tenantId: string): Promise<boolean>;
  assertSafeRole(): Promise<void>;
  close(): Promise<void>;
}

export function createSampleEraser(url: string): SampleEraser {
  const pool = openPool(url, 1);
  return {
    async erase(tenantId) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const erased = await eraseSample(client, tenantId);
        await client.query(erased ? 'COMMIT' : 'ROLLBACK');
        return erased;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    async assertSafeRole() {
      const problems = await roleProblems(pool, SAMPLE_ERASER_ROLE);
      if (problems.length > 0)
        throw new Error(`Unsafe database role for ${SAMPLE_ERASER_ROLE}: ${problems.join('; ')}`);
    },
    close: () => pool.end(),
  };
}

async function eraseSample(client: pg.PoolClient, tenantId: string): Promise<boolean> {
  await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
  // Locked, so that nothing new can be written under the business meanwhile. A real business is not even seen.
  const found = await client.query('SELECT 1 FROM tenants WHERE id = $1 FOR UPDATE', [tenantId]);
  if (!found.rowCount) return false;
  for (const table of await tablesChildrenFirst(client))
    await client.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);

  // Before the business itself goes: afterwards this role would see nothing, whatever was left.
  const left: string[] = [];
  for (const table of await tablesNamingATenant(client)) {
    const { rows } = await client.query<{ n: string }>(
      `SELECT count(tenant_id) AS n FROM ${table} WHERE tenant_id = $1`,
      [tenantId],
    );
    if (rows[0]!.n !== '0') left.push(`${table} (${rows[0]!.n})`);
  }
  if (left.length > 0)
    throw new SampleNotErased(`The sample ${tenantId} is not erased. Left in ${left.join(', ')}`);
  // Its mark, its made-up staff and the sessions that had it open go with it (triggers of sample_tenants).
  await client.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
  return true;
}

/** Every table of the businesses, from the database itself: no list to keep, so a new table is never forgotten. */
export async function tenantTables(client: pg.ClientBase): Promise<string[]> {
  const { rows } = await client.query<{ name: string }>(
    `SELECT format('%I', c.relname) AS name
       FROM pg_class c JOIN pg_policy p ON p.polrelid = c.oid AND p.polname = 'tenant_isolation'
      WHERE c.relnamespace = 'public'::regnamespace AND c.relname <> 'tenants' ORDER BY 1`,
  );
  return rows.map(({ name }) => name);
}

/** The same, and the platform's tables that name a business. Its mark is not among them: it goes with the business. */
async function tablesNamingATenant(client: pg.ClientBase): Promise<string[]> {
  const { rows } = await client.query<{ name: string }>(
    `SELECT format('%I', c.relname) AS name
       FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition
        AND c.relname <> 'sample_tenants'`,
  );
  return rows.map(({ name }) => name);
}

async function tablesChildrenFirst(client: pg.ClientBase): Promise<string[]> {
  const left = new Set(await tenantTables(client));
  const { rows } = await client.query<{ child: string; parent: string }>(
    `SELECT DISTINCT format('%I', child.relname) AS child, format('%I', parent.relname) AS parent
       FROM pg_constraint k JOIN pg_class child ON child.oid = k.conrelid JOIN pg_class parent ON parent.oid = k.confrelid
      WHERE k.contype = 'f' AND k.conrelid <> k.confrelid`,
  );
  const order: string[] = [];
  while (left.size > 0) {
    const next = [...left].filter(
      (table) => !rows.some(({ child, parent }) => parent === table && left.has(child)),
    );
    if (next.length === 0)
      throw new SampleNotErased(`Tables point at each other in a circle: ${[...left].join(', ')}`);
    for (const table of next) left.delete(table);
    order.push(...next);
  }
  return order;
}
