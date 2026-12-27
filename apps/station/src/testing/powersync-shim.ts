// Tests only: what the app's PowerSync schema needs from '@powersync/react-native', kept as plain data so a
// test can build the same tables in node:sqlite. Load it with
// jest.mock('@powersync/react-native', () => jest.requireActual('../testing/powersync-shim')).

export const column = { text: 'TEXT', integer: 'INTEGER', real: 'REAL' } as const;

export class Table {
  constructor(
    public columns: Record<string, string>,
    public options: { localOnly?: boolean } = {},
  ) {}
}

export class Schema {
  constructor(public tables: Record<string, Table>) {}
}

export class PowerSyncDatabase {
  constructor() {
    throw new Error('Tests use local-db.ts, not a PowerSync database');
  }
}
