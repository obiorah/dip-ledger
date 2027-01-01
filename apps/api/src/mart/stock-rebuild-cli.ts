// ADR 0023: pnpm stock:rebuild [--check] [<business id>]
// Makes the running positions of shop stock again from the stock ledger, for every business or one. It says how
// many stored figures were not what the ledger gives; with --check it changes nothing. It can run at any time:
// postings of the items it is at wait for it, a few hundred items at a time.
import { createTenantDatabase, sql, tenants, type TenantTx } from '@dip-ledger/db';
import { consoleDatabaseFromEnv } from '../platform/console-database.js';
import { workOutWhole } from './stock-positions.js';

const ITEMS_AT_ONCE = 200;
const args = process.argv.slice(2);
const check = args.includes('--check');
const only = args.find((arg) => !arg.startsWith('--'));

/** Ends a --check transaction without keeping what it wrote. */
class Undo extends Error {
  constructor(readonly changed: number) {
    super('Not kept');
  }
}

async function businesses(): Promise<string[]> {
  if (only) return [only];
  const database = consoleDatabaseFromEnv();
  if (!database)
    throw new Error(
      'DATABASE_CONSOLE_URL is not set. Add it to .env, or name one business by its id.',
    );
  try {
    return await database.tx(async (tx) =>
      (await tx.select({ id: tenants.id }).from(tenants).orderBy(tenants.id)).map((row) => row.id),
    );
  } finally {
    await database.close();
  }
}

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set.');
const database = createTenantDatabase(process.env.DATABASE_URL, { max: 1 });
try {
  let total = 0;
  for (const tenantId of await businesses()) {
    const inTenant = <T>(work: (tx: TenantTx) => Promise<T>) =>
      database.withTenant({ tenantId, userId: null }, work);
    const items = await inTenant(async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(
        sql`SELECT DISTINCT product_id AS id FROM stock_ledger ORDER BY 1`,
      );
      return rows.map((row) => row.id);
    });
    let changed = 0;
    for (let from = 0; from < items.length; from += ITEMS_AT_ONCE)
      changed += await inTenant(async (tx) => {
        const wrong = await workOutWhole(tx, items.slice(from, from + ITEMS_AT_ONCE));
        if (check) throw new Undo(wrong);
        return wrong;
      }).catch((error: unknown) => {
        if (error instanceof Undo) return error.changed;
        throw error;
      });
    total += changed;
    if (items.length > 0)
      console.log(
        `${tenantId}: ${items.length} items, ${changed} figures ${check ? 'differ' : 'changed'}`,
      );
  }
  console.log(`${total} figures ${check ? 'differ from the ledger' : 'changed'} in all.`);
  if (check && total > 0) process.exitCode = 1;
} finally {
  await database.close();
}
