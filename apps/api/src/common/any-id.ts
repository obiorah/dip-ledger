import { sql, type AnyPgColumn, type SQL } from '@dip-ledger/db';

/**
 * The column is one of these ids: one array, not a parameter for each, as a quarter has thousands. Reading the ids
 * first and then the rows by them also keeps Postgres on the index: across a join it guesses that a few days of shifts
 * are many, and reads every sale of the year instead (ADR 0028).
 */
export const anyId = (column: AnyPgColumn, ids: readonly string[]): SQL =>
  sql`${column} = ANY(${sql.param([...ids])}::uuid[])`;
