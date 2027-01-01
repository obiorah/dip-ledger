// Tests only: the part of Node's built-in node:sqlite (Node 22.5+, .nvmrc is 24) that local-db.ts and powersync-fake.ts use.
// The station app has no Node types, and the app itself never loads this module.
declare module 'node:sqlite' {
  type SqlValue = string | number | bigint | null | Uint8Array;
  interface StatementSync {
    all(...params: SqlValue[]): unknown[];
    run(...params: SqlValue[]): unknown;
  }
  export class DatabaseSync {
    constructor(location: string);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    function(
      name: string,
      options: { varargs: boolean },
      work: (...args: SqlValue[]) => SqlValue,
    ): void;
  }
}
