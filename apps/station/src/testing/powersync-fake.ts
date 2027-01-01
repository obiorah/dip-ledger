import { DatabaseSync } from 'node:sqlite';
import { column, Schema, Table } from './powersync-shim';

// Tests only: a PowerSyncDatabase on node:sqlite, so that powersync.ts runs as it does on a phone, apart from the
// sync service itself. Databases are kept by file name, so a second one on the same file is the app after a restart.
// Load it with jest.mock('@powersync/react-native', () => jest.requireActual('../testing/powersync-fake')).

export { column, Schema, Table };

type Value = string | number | null;
interface Connector {
  fetchCredentials(): Promise<unknown>;
  uploadData?(): Promise<void>;
}
interface Queued {
  op: 'PUT';
  type: string;
  id: string;
  metadata: string;
  data: Record<string, unknown>;
}

const files = new Map<string, DatabaseSync>();
export const forgetFiles = () => files.clear();
/** For a test with several phones: whose files the next app opens, and what the last one connected with. */
export const phone: { name: string; connector: Connector | null } = { name: '', connector: null };
const quote = (name: string) => `"${name}"`;

export class PowerSyncDatabase {
  private readonly sqlite: DatabaseSync;
  private readonly watching: { onChange: () => void; signal: AbortSignal }[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  currentStatus = { connected: false, uploading: false, downloading: false, lastSyncedAt: null };

  constructor({ schema, database }: { schema: Schema; database: { dbFilename: string } }) {
    const file = `${phone.name}/${database.dbFilename}`;
    const known = files.get(file);
    this.sqlite = known ?? new DatabaseSync(':memory:');
    if (known) return;
    files.set(file, this.sqlite);
    // PowerSync's own function: no upload waits for the service's answer here.
    this.sqlite.function('powersync_control', { varargs: true }, () => null);
    this.sqlite.function('uuid', { varargs: false }, () => crypto.randomUUID());
    this.sqlite.exec('CREATE TABLE ps_crud (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT)');
    for (const [name, table] of Object.entries(schema.tables)) {
      const columns = Object.entries(table.columns).map(([each, type]) => `${quote(each)} ${type}`);
      this.sqlite.exec(
        `CREATE TABLE ${quote(name)} (${['id TEXT PRIMARY KEY', ...columns, '_metadata TEXT'].join(', ')})`,
      );
      if (table.options.localOnly) continue;
      // As PowerSync queues a new record: its table, its id, its columns that have a value, and who made it.
      const values = Object.keys(table.columns).flatMap((each) => [
        `'${each}'`,
        `NEW.${quote(each)}`,
      ]);
      this.sqlite.exec(
        `CREATE TRIGGER ${quote(`crud_${name}`)} AFTER INSERT ON ${quote(name)}
         BEGIN INSERT INTO ps_crud (data) VALUES (json_object('op', 'PUT', 'type', '${name}', 'id', NEW.id,
           'metadata', NEW._metadata, 'data', json_patch('{}', json_object(${values.join(', ')})))); END`,
      );
    }
  }

  async getAll<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.sqlite.prepare(sql).all(...(params as Value[])) as T[];
  }
  async getOptional<T>(sql: string, params: unknown[] = []): Promise<T | null> {
    return (await this.getAll<T>(sql, params))[0] ?? null;
  }
  /** The first changes of the queue; they leave it only when `complete` is called. */
  async getCrudBatch(limit: number) {
    const queued = await this.getAll<{ id: number; data: string }>(
      'SELECT id, data FROM ps_crud ORDER BY id LIMIT ?',
      [limit],
    );
    if (queued.length === 0) return null;
    return {
      crud: queued.map((row) => {
        const { type: table, data: opData, ...rest } = JSON.parse(row.data) as Queued;
        return { ...rest, clientId: row.id, table, opData };
      }),
      complete: async () =>
        void this.sqlite.prepare('DELETE FROM ps_crud WHERE id <= ?').run(queued.at(-1)!.id),
    };
  }
  writeTransaction<T>(run: (tx: unknown) => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => {
      this.sqlite.exec('BEGIN');
      try {
        const result = await run({
          getAll: this.getAll.bind(this),
          getOptional: this.getOptional.bind(this),
          execute: async (sql: string, params: unknown[] = []) =>
            void this.sqlite.prepare(sql).run(...(params as Value[])),
        });
        this.sqlite.exec('COMMIT');
        return result;
      } catch (error) {
        this.sqlite.exec('ROLLBACK');
        throw error;
      }
    });
    this.queue = next.catch(() => undefined);
    void next.then(
      () => this.watching.forEach((each) => !each.signal.aborted && each.onChange()),
      () => undefined,
    );
    return next;
  }
  /** As the SDK does: a connect asks for a token; what fails is tried again later. */
  async connect(connector: Connector) {
    phone.connector = connector;
    await connector.fetchCredentials().catch(() => undefined);
  }
  async disconnect() {}
  async disconnectAndClear() {
    const tables = this.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as { name: string }[];
    for (const { name } of tables) this.sqlite.exec(`DELETE FROM ${quote(name)}`);
  }
  registerListener() {
    return () => undefined;
  }
  onChangeWithCallback(handler: { onChange: () => void }, options: { signal: AbortSignal }) {
    this.watching.push({ onChange: handler.onChange, signal: options.signal });
  }
}
