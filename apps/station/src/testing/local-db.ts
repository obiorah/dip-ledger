import { DatabaseSync } from 'node:sqlite';
import type { TillDb } from '../till/till-store';
import type { Table } from './powersync-shim';

// Tests only: the phone's database as PowerSync lays it out, in node:sqlite. Each table of the app's schema
// is a view over JSON rows in ps_data__<table>, with each column cast as PowerSync casts it, and changes
// waiting to upload sit in ps_crud. The till's SQL runs on it unchanged. Needs the PowerSync shim
// (powersync-shim.ts) so the app's schema loads in Jest.

type Value = string | number | null;

export interface LocalDb {
  db: TillDb;
  /** Writes a row as a sync would: a whole row, replacing any with the same id. */
  put(table: string, id: string, row: Record<string, Value>): void;
  /** Takes a row away, as a sync does when it leaves the device's buckets. */
  remove(table: string, id: string): void;
  /** A change waiting to upload, as ps_crud holds it. Watchers hear of ps_crud, not of the table. */
  queue(
    op: 'PUT' | 'PATCH' | 'DELETE',
    table: string,
    id: string,
    data?: Record<string, Value>,
  ): void;
  /** The number of SQL statements run so far. */
  statements(): number;
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** `schema` is the app's own, loaded with the shim, so its tables are the shim's. */
export function localDb(schema: object): LocalDb {
  const sqlite = new DatabaseSync(':memory:');
  const tables = (schema as unknown as { tables: Record<string, Table> }).tables;
  sqlite.exec(
    'CREATE TABLE ps_crud (id INTEGER PRIMARY KEY AUTOINCREMENT, tx_id INTEGER, data TEXT)',
  );
  for (const [name, table] of Object.entries(tables)) {
    const store = quote(`ps_data__${name}`);
    sqlite.exec(`CREATE TABLE ${store} (id TEXT PRIMARY KEY, data TEXT)`);
    const columns = Object.entries(table.columns).map(
      ([column, type]) =>
        `CAST(json_extract(data, ${`'$.${column}'`}) AS ${type}) AS ${quote(column)}`,
    );
    sqlite.exec(`CREATE VIEW ${quote(name)} AS SELECT id, ${columns.join(', ')} FROM ${store}`);
  }

  let count = 0;
  const listeners: {
    tables: string[];
    onChange: (event: { changedTables: string[] }) => void;
    signal: AbortSignal;
  }[] = [];
  /** Tells watchers, as PowerSync does: by the table that holds the rows. */
  const notify = (table: string) => {
    const stored = table === 'ps_crud' ? table : `ps_data__${table}`;
    for (const listener of listeners)
      if (!listener.signal.aborted && listener.tables.includes(table))
        listener.onChange({ changedTables: [stored] });
  };
  const known = (table: string) => {
    if (!tables[table]) throw new Error(`No table ${table} in the app's schema`);
    return quote(`ps_data__${table}`);
  };

  const db: TillDb = {
    async getAll<T>(sql: string, params: unknown[] = []) {
      count += 1;
      return sqlite.prepare(sql).all(...(params as Value[])) as T[];
    },
    async writeTransaction() {
      throw new Error('local-db.ts reads only; write rows with put()');
    },
    onChangeWithCallback(handler, options) {
      listeners.push({
        tables: options.tables,
        onChange: handler.onChange,
        signal: options.signal,
      });
    },
  };

  return {
    db,
    put(table, id, row) {
      sqlite
        .prepare(`INSERT OR REPLACE INTO ${known(table)} (id, data) VALUES (?, ?)`)
        .run(id, JSON.stringify(row));
      notify(table);
    },
    remove(table, id) {
      sqlite.prepare(`DELETE FROM ${known(table)} WHERE id = ?`).run(id);
      notify(table);
    },
    queue(op, table, id, data) {
      known(table);
      sqlite
        .prepare('INSERT INTO ps_crud (tx_id, data) VALUES (?, ?)')
        .run(1, JSON.stringify({ op, type: table, id, data }));
      notify('ps_crud');
    },
    statements: () => count,
  };
}
