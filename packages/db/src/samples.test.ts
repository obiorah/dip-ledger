import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createSampleEraser, SampleNotErased, tenantTables } from './samples.js';
import { createTestDatabase, withClient } from './testing/index.js';

// ONB-05, ADR 0034: the proofs asked for before a sample may be erased anywhere. The tables come from the database, so a
// new one is tested without anybody thinking of it. Every table holds rows of two real businesses and of two samples.

const database = await createTestDatabase();
const admin = new pg.Client({ connectionString: database.adminUrl });
await admin.connect();
const tables = await tenantTables(admin);
const ledgers = new Set(
  (
    await admin.query<{ name: string }>(
      `SELECT DISTINCT format('%I', c.relname) AS name FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE t.tgfoid = 'app_private.refuse_change'::regproc AND (t.tgtype & 9) = 9`,
    )
  ).rows.map(({ name }) => name),
);

const ERASER = 'app_sample_eraser';
const people = { owner: randomUUID(), other: randomUUID(), third: randomUUID() };
const [real, neighbour, sample, otherSample] = [
  randomUUID(),
  randomUUID(),
  randomUUID(),
  randomUUID(),
] as const;

await admin.query(
  `INSERT INTO users (id, name, email) VALUES ($1, 'Ada', 'a@x.test'), ($2, 'Obi', 'b@x.test'), ($3, 'Efe', 'c@x.test')`,
  Object.values(people),
);
await makeBusiness(real);
await makeBusiness(neighbour);
await makeBusiness(sample, people.owner);
await makeBusiness(otherSample, people.other);
// The made-up staff of a sample, and a real person whose address only looks alike.
await admin.query(
  `INSERT INTO users (name, email) VALUES ('Sample Attendant', $1), ('Sample Other', $2), ('Real', $3)`,
  [`1@${sample}.sample.invalid`, `1@${otherSample}.sample.invalid`, `${sample}@x.test`],
);
await admin.query(
  `INSERT INTO sessions (id, user_id, token, expires_at, active_tenant_id) VALUES ($1, $2, 't', now(), $3)`,
  [randomUUID(), people.owner, sample],
);
await fillEveryTable();

async function makeBusiness(id: string, sampleOf?: string): Promise<void> {
  await admin.query('BEGIN');
  await admin.query(`INSERT INTO tenants (id, name) VALUES ($1, $2)`, [id, `Business ${id}`]);
  if (sampleOf)
    await admin.query(
      `INSERT INTO sample_tenants (tenant_id, owner_user_id, real_tenant_id) VALUES ($1, $2, $3)`,
      [id, sampleOf, real],
    );
  await admin.query('COMMIT');
}

/**
 * One row for each business in every table. What is tested are the locks and not the meaning of a row, so each column gets
 * any value of its type, without the checks and the triggers, which come back at once.
 */
async function fillEveryTable(): Promise<void> {
  const { rows: columns } = await admin.query<{ table: string; column: string; type: string }>(
    `SELECT format('%I', c.relname) AS table, format('%I', a.attname) AS column, t.typname AS type
       FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_type t ON t.oid = a.atttypid
      WHERE format('%I', c.relname) = ANY($1) AND c.relnamespace = 'public'::regnamespace AND a.attnum > 0
        AND NOT a.attisdropped AND a.attnotnull AND a.attgenerated = '' AND a.attidentity = ''`,
    [tables],
  );
  const { rows: checks } = await admin.query<{ table: string; name: string }>(
    `SELECT format('%I', c.relname) AS table, format('%I', k.conname) AS name FROM pg_constraint k
       JOIN pg_class c ON c.oid = k.conrelid
      WHERE k.contype = 'c' AND format('%I', c.relname) = ANY($1)`,
    [tables],
  );
  const value: Record<string, string> = {
    uuid: 'gen_random_uuid()',
    text: 'left(gen_random_uuid()::text, 8)',
    varchar: 'left(gen_random_uuid()::text, 8)',
    int2: '1',
    int4: '(random() * 1000000)::int',
    int8: '(random() * 1000000)::bigint',
    numeric: '1',
    bool: 'true',
    date: 'current_date',
    time: 'localtime',
    timestamptz: 'clock_timestamp()',
    jsonb: `'{}'::jsonb`,
    json: `'{}'::json`,
    bytea: `'\\x00'::bytea`,
    _text: `'{}'::text[]`,
    _uuid: `'{}'::uuid[]`,
    _int4: `'{}'::int[]`,
  };
  await admin.query('SET session_replication_role = replica');
  for (const { table, name } of checks)
    await admin.query(`ALTER TABLE ${table} DROP CONSTRAINT ${name}`);
  for (const table of tables)
    for (const tenant of [real, neighbour, sample, otherSample]) {
      const own = columns.filter((column) => column.table === table);
      const values = own.map(({ column, type }) => {
        if (column === 'tenant_id') return `'${tenant}'`;
        if (!value[type]) throw new Error(`No value for ${table}.${column} (${type})`);
        return value[type];
      });
      await admin.query(
        `INSERT INTO ${table} (${own.map(({ column }) => column).join(', ')}) VALUES (${values.join(', ')})`,
      );
    }
  await admin.query('SET session_replication_role = origin');
}

/** Runs as one role inside a transaction that is always rolled back. */
async function as<T>(role: string, tenant: string, fn: (q: pg.Client) => Promise<T>): Promise<T> {
  await admin.query('BEGIN');
  try {
    await admin.query(`SET LOCAL ROLE ${role}`);
    await admin.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenant]);
    return await fn(admin);
  } finally {
    await admin.query('ROLLBACK');
  }
}
const rowsOf = async (table: string, tenant: string) =>
  Number(
    (
      await admin.query<{ n: string }>(
        `SELECT count(*) AS n FROM ${table} WHERE ${table === 'tenants' ? 'id' : 'tenant_id'} = $1`,
        [tenant],
      )
    ).rows[0]!.n,
  );
/** How many rows a deletion took, or why it was refused. */
const deleting = (role: string, table: string, tenant: string) =>
  as(role, tenant, (q) =>
    q.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenant]).then(
      ({ rowCount }) => rowCount,
      (error: Error) => error.message,
    ),
  );
async function withoutPolicy(table: string, fn: () => Promise<void>): Promise<void> {
  await admin.query(`ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`);
  try {
    await fn();
  } finally {
    await admin.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
  }
}

afterAll(async () => {
  await admin.end();
  await database.drop();
});

it('ONB-05 the tables are found: more than a hundred, and the ledgers among them', () => {
  expect(tables.length).toBeGreaterThan(120);
  expect(ledgers.size).toBeGreaterThan(70);
  for (const table of ['stock_ledger', 'tank_ledger', 'audit_log', 'shifts', 'products'])
    expect(tables).toContain(table);
});

describe.each(tables)('ONB-05 %s', (table) => {
  const ledger = ledgers.has(table);

  it(`ONB-05 ${table}: a row of a real business cannot be erased by the eraser`, async () => {
    expect(await rowsOf(table, real)).toBeGreaterThan(0);
    expect(await deleting(ERASER, table, real)).toBe(0);
    // Not even seen, whichever business it says it works for.
    for (const tenant of [real, sample])
      expect(
        await as(
          ERASER,
          tenant,
          async (q) =>
            (await q.query(`SELECT 1 FROM ${table} WHERE tenant_id = $1`, [real])).rowCount,
        ),
      ).toBe(0);
  });

  it(`ONB-05 ${table}: the eraser cannot write, change or empty it, for a sample either`, async () => {
    for (const statement of [
      `UPDATE ${table} SET tenant_id = tenant_id`,
      `INSERT INTO ${table} (tenant_id) VALUES ('${sample}')`,
      `TRUNCATE ${table}`,
    ])
      await expect(as(ERASER, sample, (q) => q.query(statement))).rejects.toThrow(
        'permission denied',
      );
  });

  // What may be changed has no such trigger; there the policy and the missing rights are the locks.
  if (!ledger) return;
  it(`ONB-05 ${table}: the trigger alone refuses, with the policies away`, async () => {
    await withoutPolicy(table, async () => {
      expect(await deleting(ERASER, table, real)).toContain('is append-only');
      expect(String(await deleting(ERASER, table, sample))).not.toContain('is append-only');
      await expect(as(ERASER, sample, (q) => q.query(`DELETE FROM ${table}`))).rejects.toThrow(
        'is append-only',
      );
    });
  });

  it(`ONB-05 ${table}: nobody else erases a row, of a sample either`, async () => {
    for (const tenant of [real, sample]) {
      expect(await deleting('app_owner', table, tenant)).toContain('is append-only');
      expect(await deleting('app_user', table, tenant)).toMatch(/permission denied|is append-only/);
      await admin.query('BEGIN');
      await expect(
        admin.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenant]),
      ).rejects.toThrow('is append-only');
      await admin.query('ROLLBACK');
    }
  });
});

describe('ONB-05 the mark of a sample', () => {
  const mark = (tenant: string) =>
    `INSERT INTO sample_tenants (tenant_id, owner_user_id, real_tenant_id) VALUES ('${tenant}', '${people.third}', '${real}')`;

  it.each(['app_user', 'app_owner', 'postgres'])(
    'ONB-05 as %s a business that exists can never become a sample',
    async (role) => {
      await expect(as(role, real, (q) => q.query(mark(real)))).rejects.toThrow('not allowed');
      // Nor by making it look new: the moment it was made never changes.
      await expect(
        as(role, real, (q) =>
          q.query(`UPDATE tenants SET created_at = now() WHERE id = '${real}'`),
        ),
      ).rejects.toThrow('never change');
      await expect(
        as(role, real, (q) =>
          q.query(`UPDATE tenants SET id = gen_random_uuid() WHERE id = '${real}'`),
        ),
      ).rejects.toThrow('never change');
    },
  );

  it.each(['app_user', 'app_owner', 'postgres', ERASER])(
    'ONB-05 as %s a mark cannot be changed, moved or taken away',
    async (role) => {
      for (const statement of [
        `UPDATE sample_tenants SET tenant_id = '${real}' WHERE tenant_id = '${sample}'`,
        `UPDATE sample_tenants SET owner_user_id = '${people.third}' WHERE tenant_id = '${sample}'`,
        `DELETE FROM sample_tenants WHERE tenant_id = '${sample}'`,
        `TRUNCATE sample_tenants`,
      ])
        await expect(as(role, sample, (q) => q.query(statement))).rejects.toThrow(
          /not allowed|permission denied/,
        );
    },
  );

  it('ONB-05 one sample at a time for each owner', async () => {
    await admin.query('BEGIN');
    await admin.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Second')`, [people.third]);
    await expect(
      admin.query(
        `INSERT INTO sample_tenants (tenant_id, owner_user_id, real_tenant_id) VALUES ($1, $2, $3)`,
        [people.third, people.owner, real],
      ),
    ).rejects.toThrow('sample_tenants_owner_user_id_unique');
    await admin.query('ROLLBACK');
  });
});

describe('ONB-05 erasing', () => {
  const eraser = createSampleEraser(database.eraserUrl);
  afterAll(() => eraser.close());

  /** Everything but this sample: each table's rows, whole. */
  async function everythingBut(tenant: string): Promise<Record<string, string>> {
    const { rows } = await admin.query<{ name: string; scoped: boolean }>(
      `SELECT format('%I', c.relname) AS name, EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid
                AND a.attname = 'tenant_id' AND NOT a.attisdropped) AS scoped
         FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')`,
    );
    const sums: Record<string, string> = {};
    for (const { name, scoped } of rows) {
      const where = scoped
        ? `WHERE t.tenant_id <> '${tenant}'`
        : name === 'tenants'
          ? `WHERE t.id <> '${tenant}'`
          : name === 'users'
            ? `WHERE t.email NOT LIKE '%@${tenant}.sample.invalid'`
            : name === 'sessions'
              ? `WHERE t.active_tenant_id IS DISTINCT FROM '${tenant}'`
              : '';
      sums[name] = (
        await admin.query<{ sum: string }>(
          `SELECT count(*) || ':' || coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)), '') AS sum FROM ${name} t ${where}`,
        )
      ).rows[0]!.sum;
    }
    return sums;
  }

  it('ONB-05 its connection is the right role, and nothing lets it skip a policy', async () => {
    await expect(eraser.assertSafeRole()).resolves.toBeUndefined();
    await expect(createSampleEraser(database.appUrl).assertSafeRole()).rejects.toThrow('expected');
  });

  it('ONB-05 a real business is not erased, and neither is one that does not exist', async () => {
    const before = await everythingBut(randomUUID());
    expect(await eraser.erase(real)).toBe(false);
    expect(await eraser.erase(randomUUID())).toBe(false);
    expect(await everythingBut(randomUUID())).toEqual(before);
  });

  it('ONB-05 with one row left somewhere nothing at all is erased, and it says where', async () => {
    await admin.query(`INSERT INTO billing_schedule (tenant_id, next_at) VALUES ($1, now())`, [
      sample,
    ]);
    await expect(eraser.erase(sample)).rejects.toThrow(SampleNotErased);
    await expect(eraser.erase(sample)).rejects.toThrow('billing_schedule (1)');
    for (const table of ['tenants', ...tables])
      expect(await rowsOf(table, sample), table).toBeGreaterThan(0);
    await admin.query(`DELETE FROM billing_schedule WHERE tenant_id = $1`, [sample]);
  });

  it('ONB-05 no table holds the sample any more, and every other row is as it was', async () => {
    const before = await everythingBut(sample);
    expect(await eraser.erase(sample)).toBe(true);
    for (const table of ['tenants', 'sample_tenants', ...tables])
      expect(await rowsOf(table, sample), table).toBe(0);
    const { rows } = await admin.query(
      `SELECT 1 FROM users WHERE email LIKE $1 UNION ALL SELECT 1 FROM sessions WHERE active_tenant_id = $2`,
      [`%@${sample}.sample.invalid`, sample],
    );
    expect(rows).toEqual([]);
    const after = await everythingBut(sample);
    // The owner's session stays, and has no business open.
    expect(after.sessions).not.toBe(before.sessions);
    expect({ ...after, sessions: '' }).toEqual({ ...before, sessions: '' });
    expect(await eraser.erase(sample)).toBe(false);
  });

  it('ONB-05 a table made later is covered by enable_tenant_rls alone', async () => {
    await withClient(database.ownerUrl, async (owner) => {
      await owner.query(
        `CREATE TABLE made_later (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants (id))`,
      );
      await owner.query(`SELECT app_private.enable_tenant_rls('made_later')`);
      await owner.query(
        `CREATE TRIGGER made_later_append_only BEFORE UPDATE OR DELETE ON made_later FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change()`,
      );
    });
    await admin.query(`INSERT INTO made_later (tenant_id) VALUES ($1), ($2)`, [real, otherSample]);
    expect(await deleting(ERASER, 'made_later', real)).toBe(0);
    expect(await eraser.erase(otherSample)).toBe(true);
    expect([await rowsOf('made_later', real), await rowsOf('made_later', otherSample)]).toEqual([
      1, 0,
    ]);
    await admin.query('DROP TABLE made_later');
  });
});
