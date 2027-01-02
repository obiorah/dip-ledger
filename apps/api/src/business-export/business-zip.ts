import { once } from 'node:events';
import { Readable } from 'node:stream';
import { ZipFile } from 'yazl';
import { sql, type TenantDatabase, type TenantTx } from '@dip-ledger/db';
import { csvCell } from '@dip-ledger/domain';
import type { StorageService } from '../storage/storage.service.js';
import {
  EXPORTED_TABLES,
  exportColumns,
  EXTRA_COLUMNS,
  isExported,
  ONLY_ROWS,
  type ExportColumn,
} from './export-tables.js';

const ROWS_AT_ONCE = 2_000;
/** Files made from the records, this export among them. */
const MADE_FILES = /^(report-exports|business-exports)\//;

interface DatabaseColumn extends Record<string, unknown> {
  table: string;
  name: string;
  type: string;
}

/** The columns as the application's own role may read them, in the order of each table. */
async function columnsOf(tx: TenantTx): Promise<Map<string, DatabaseColumn[]>> {
  const { rows } = await tx.execute<DatabaseColumn>(
    sql`SELECT table_name AS "table", column_name AS "name", data_type AS "type"
          FROM information_schema.columns WHERE table_schema = 'public' ORDER BY ordinal_position`,
  );
  const tables = new Map<string, DatabaseColumn[]>();
  for (const row of rows) tables.set(row.table, [...(tables.get(row.table) ?? []), row]);
  return tables;
}

const line = (cells: readonly string[]) => `${cells.join(',')}\r\n`;

/** One table as CSV, read in steps, so that a year of sales is never in memory at once. */
async function* csvOf(
  tx: TenantTx,
  table: string,
  found: readonly DatabaseColumn[],
): AsyncGenerator<string> {
  const columns: ExportColumn[] = [
    ...found
      .filter(({ name }) => isExported(table, name))
      .flatMap(({ name, type }) => exportColumns(table, name, type)),
    ...(EXTRA_COLUMNS[table] ?? []),
  ];
  // The byte order mark tells Excel that the names are UTF-8.
  yield `\uFEFF${line(columns.map(({ heading }) => csvCell(heading)))}`;
  const time = found.find(({ type }) => type === 'timestamp with time zone' || type === 'date');
  // Nothing here comes from a request: the names are from the lists beside this and the database itself.
  const select = sql.raw(
    `SELECT ${columns.map(({ select: part }, n) => `${part} AS c${n}`).join(', ')} FROM "${table}" t` +
      (ONLY_ROWS[table] ? ` WHERE ${ONLY_ROWS[table]}` : '') +
      (time ? ` ORDER BY t."${time.name}"` : ''),
  );
  await tx.execute(sql`DECLARE export_rows NO SCROLL CURSOR FOR ${select}`);
  for (;;) {
    const { rows } = await tx.execute<Record<string, string | null>>(
      sql.raw(`FETCH ${ROWS_AT_ONCE} FROM export_rows`),
    );
    if (rows.length > 0)
      yield rows
        .map((row) =>
          line(
            columns.map(({ text }, n) => {
              const value = row[`c${n}`] ?? '';
              return text ? csvCell(value) : value;
            }),
          ),
        )
        .join('');
    if (rows.length < ROWS_AT_ONCE) break;
  }
  await tx.execute(sql`CLOSE export_rows`);
}

const readme = (business: string, at: Date) =>
  [
    `All records of ${business} in Dip Ledger, as they were on ${at.toISOString().slice(0, 16).replace('T', ' ')} UTC.`,
    '',
    'The folder "records" has one file per kind of record. Each opens in Excel or another spreadsheet.',
    'Amounts are in naira, and times are Lagos time. An "id" joins a row to the other files: the "Sale id" of an item is',
    'the "Id" of its sale. The folder "files" has the photos, licences and the logo; "Object path" in documents.csv is',
    'where each photo is.',
    '',
    'Passwords, PINs and keys are not in here. Nobody can read a PIN or a password back, us included.',
    'These are personal data of your staff and others: keep this file safe and delete it when you no longer need it.',
    '',
    ...Object.entries(EXPORTED_TABLES).map(
      ([table, title]) => `records/${fileName(table)}  ${title}`,
    ),
    '',
  ].join('\r\n');

const fileName = (table: string) => `${table.replaceAll('_', '-')}.csv`;

/**
 * NFR-08 (ADR 0029): everything of one business as a ZIP, made while it is read. The records come from one moment; row-level
 * security keeps every other business out, and the files are those under the business's own id.
 */
export function businessZip(
  db: TenantDatabase,
  storage: StorageService,
  tenantId: string,
  at: Date,
): Readable {
  const zip = new ZipFile();
  const output = zip.outputStream as Readable;
  // The store gave up: stop reading, or the transaction would stay open for ever.
  const given = once(output, 'close').then(() => {
    throw new Error('The file was closed before it was whole.');
  });
  given.catch(() => undefined);
  // One entry after the other: the next is opened once this one has been read to its end.
  const add = async (entry: Readable, path: string, compress: boolean) => {
    const read = once(entry, 'end');
    zip.addReadStream(entry, path, { mtime: at, compress });
    try {
      await Promise.race([read, given]);
    } finally {
      entry.destroy();
    }
  };
  const fill = async () => {
    await db.withTenant(
      { tenantId, userId: null },
      async (tx) => {
        const columns = await columnsOf(tx);
        const { rows } = await tx.execute<{ name: string }>(sql`SELECT name FROM tenants`);
        zip.addBuffer(Buffer.from(readme(rows[0]!.name, at)), 'README.txt', { mtime: at });
        for (const table of Object.keys(EXPORTED_TABLES))
          await add(
            Readable.from(csvOf(tx, table, columns.get(table) ?? [])),
            `records/${fileName(table)}`,
            true,
          );
      },
      { snapshot: true },
    );
    for await (const path of storage.paths(tenantId))
      if (!MADE_FILES.test(path))
        // Photos are compressed already.
        await add(await storage.getStream(tenantId, path), `files/${path}`, false);
    zip.end();
  };
  // What goes wrong while reading breaks the ZIP, so that half a business is never stored as a whole one.
  zip.on('error', (error: Error) => output.destroy(error));
  fill().catch((error: Error) => output.destroy(error));
  return output;
}
