// NFR-04, NFR-06: somebody signed in who puts ids that are not theirs in every field the API reads: in the address, the
// query, the body and in what a device uploads. First another business's, then another station's of their own.
import 'reflect-metadata';
import { appendFileSync } from 'node:fs';
import { BadRequestException, type INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';
import type { z } from 'zod';
import { withClient } from '@dip-ledger/db/testing';
import { SyncHandlerRegistry, SyncRejection } from '../../src/sync/sync-handlers.js';
import { createWorld, deviceClient, signIn, type ApiClient, type World } from '../support/world.js';
import { createRefs, TABLE_FIXTURES } from '../tenancy/fixtures.js';
import { freshId, sample } from './samples.js';
import { bootDiscovered, servedRoutes, type ServedRoute } from './served.js';

/** While it is set, what reads a request says which contract it reads it with, and refuses it. */
const probe = vi.hoisted(() => ({ on: false, seen: [] as unknown[] }));
vi.mock('../../src/common/http.js', async (original) => {
  const real = await original<typeof import('../../src/common/http.js')>();
  return {
    ...real,
    parse: (schema: never, value: unknown) => {
      if (probe.on) {
        probe.seen.push(schema);
        // A query before a body: let it pass when it can, to see what is read next.
        const read = (schema as z.ZodType).safeParse(value ?? {});
        if (!read.success) throw new BadRequestException('probe');
        if (probe.seen.length > 1) throw new BadRequestException('probe');
        return read.data;
      }
      return real.parse(schema, value);
    },
  };
});
vi.mock('../../src/forecourt/shifts/shift-records.js', async (original) => {
  const real = await original<typeof import('../../src/forecourt/shifts/shift-records.js')>();
  return {
    ...real,
    newRecord: (entry: never, schema: never) => {
      if (probe.on) {
        probe.seen.push(schema);
        throw new SyncRejection('PROBE', 'probe');
      }
      return real.newRecord(entry, schema);
    },
  };
});

/** The rows an attack must not touch, with every id in them by the column it stands in. */
interface Scope {
  where: string;
  value: string;
  ids: Map<string, string[]>;
  all: Set<string>;
  /** The ids of its own rows: what an answer must not show. */
  rows: Set<string>;
}

let app: INestApplication;
let a: World;
let b: World;
let owner: ApiClient;
let manager: ApiClient;
let ownerDevice: ApiClient;
let managerDevice: ApiClient;
let business: Scope;
let station: Scope;
const adminUrl = inject('testDatabase').adminUrl;

beforeAll(async () => {
  const booted = await bootDiscovered();
  app = booted.app;
  const url = booted.baseUrl;
  a = await createWorld(adminUrl, { label: 'attack-a' });
  b = await createWorld(adminUrl, { label: 'attack-b' });
  // Each has one more station, with a row in every table.
  const other: Record<string, string> = {};
  await withClient(adminUrl, async (admin) => {
    for (const { tenantId } of [a, b]) {
      const refs = await createRefs(admin, tenantId);
      other[tenantId] = refs.stationId;
      await admin.query('UPDATE subscriptions SET id = $1 WHERE tenant_id = $2', [
        refs.subscriptionId,
        tenantId,
      ]);
      // A row may point at another table's: those that cannot stand yet are tried again.
      let waiting = Object.entries(TABLE_FIXTURES).filter(([, { column }]) => column !== 'id');
      for (let left = Infinity; waiting.length > 0 && waiting.length < left;) {
        left = waiting.length;
        const refused: typeof waiting = [];
        for (const each of waiting) {
          const row = each[1].values(tenantId, refs);
          const names = Object.keys(row);
          await admin
            .query(
              `INSERT INTO "${each[0]}" (${names.map((name) => `"${name}"`).join()}) VALUES (${names.map((_, i) => `$${i + 1}`).join()}) ON CONFLICT DO NOTHING`,
              Object.values(row),
            )
            .catch((error: Error) => {
              refused.push(each);
              log(`${each[0]}: ${error.message}`);
            });
        }
        waiting = refused;
      }
      expect(waiting.map(([table]) => table)).toEqual([]);
    }
  });
  business = await scopeOf('tenant_id', b.tenantId);
  station = await scopeOf('station_id', other[a.tenantId]!);
  owner = await signIn(url, a.owner.email, a.tenantId);
  manager = await signIn(url, a.manager.email, a.tenantId);
  ownerDevice = await deviceClient(url, a, a.owner);
  managerDevice = await deviceClient(url, a, a.manager);
}, 120_000);

afterAll(() => app?.close());

async function tablesWith(column: string): Promise<{ name: string; uuids: string[] }[]> {
  return withClient(adminUrl, async (admin) => {
    const { rows } = await admin.query<{ name: string; uuids: string[] }>(
      `SELECT c.relname AS name, array_agg(a.attname::text) FILTER (WHERE a.atttypid = 'uuid'::regtype) AS uuids
         FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition AND c.relnamespace = 'public'::regnamespace
        GROUP BY c.relname HAVING bool_or(a.attname = $1) ORDER BY 1`,
      [column],
    );
    return rows;
  });
}

async function scopeOf(where: string, value: string): Promise<Scope> {
  const ids = new Map<string, string[]>([[where, [value]]]);
  const own = new Set([value]);
  const tables = await tablesWith(where);
  await withClient(adminUrl, async (admin) => {
    for (const { name, uuids } of tables) {
      const { rows } = await admin.query<Record<string, string | null>>(
        `SELECT ${uuids.map((column) => `"${column}"`).join()} FROM "${name}" WHERE "${where}" = $1`,
        [value],
      );
      for (const row of rows)
        for (const [column, id] of Object.entries(row)) {
          if (!id) continue;
          if (column === 'id') own.add(id);
          const key = column === 'id' ? name : column;
          ids.set(key, [...(ids.get(key) ?? []), id]);
        }
    }
  });
  return { where, value, ids, all: new Set([...ids.values()].flat()), rows: own };
}

/** One line for each table, which changes with any row of the scope. */
async function fingerprint({ where, value }: Scope): Promise<string[]> {
  const tables = await tablesWith(where);
  return withClient(adminUrl, async (admin) => {
    const { rows } = await admin.query<{ line: string }>(
      tables
        .map(
          ({ name }) =>
            `SELECT '${name} ' || count(*) || ' ' || coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)), '') AS line FROM "${name}" t WHERE "${where}" = '${value}'`,
        )
        .join(' UNION ALL '),
    );
    return rows.map((row) => row.line);
  });
}

const snake = (name: string) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** What a word of an address is called in the database, where that is not its plural with underscores. */
const TABLE_OF: Record<string, string> = {
  catalogue: 'products',
  categories: 'product_categories',
  accounts: 'bank_accounts',
  matches: 'bank_matches',
  statements: 'bank_statements',
  transfers: 'stock_transfers',
  'write-offs': 'stock_write_offs',
  attention: 'sync_uploads',
  grants: 'support_grants',
  exports: 'report_exports',
  'custom-fields': 'product_custom_fields',
  invoices: 'billing_invoices',
};

function foreign(scope: Scope, field: string, missed?: Set<string>): string {
  const column = snake(field).replace(/_ids$/, '_id').replace(/^ids$/, 'id');
  const bare = column.replace(/^(from|to|new|main|default|parent|reverses|approved|other)_/, '');
  const table = bare.replace(/_id$/, '');
  for (const key of [
    column,
    bare,
    `${table}s`,
    `${table}es`,
    `mart_${table}s`,
    `stock_${table}s`,
  ]) {
    const found = scope.ids.get(key)?.[0];
    if (found) return found;
  }
  if (column !== 'id') missed?.add(field);
  return column === 'id' ? freshId() : [...scope.all][0]!;
}

function address(route: ServedRoute, scope: Scope, missed: Set<string>): string {
  const words = route.path.split('/');
  return words
    .map((word, i) => {
      if (!word.startsWith(':')) return word;
      if (word === ':key') return 'daily-sales';
      if (word !== ':id') return foreign(scope, word.slice(1), missed);
      const noun = words[i - 1]!;
      const found = scope.ids.get(TABLE_OF[noun] ?? noun.replaceAll('-', '_'))?.[0];
      if (!found) missed.add(`${route.path}`);
      return found ?? [...scope.all][0]!;
    })
    .join('/');
}

const query = (values: unknown) =>
  new URLSearchParams(
    Object.entries((values ?? {}) as Record<string, unknown>)
      .filter(([, value]) => value !== null && typeof value !== 'object')
      .map(([key, value]) => [key, String(value)]),
  ).toString();

/** ATTACK_LOG=<file> keeps every answer, to see that the attacks get as far as they should. */
const DUMP = process.env.ATTACK_LOG;
const log = (line: string) => DUMP && appendFileSync(DUMP, `${line}\n`);

/** INV-05: who sends stock picks the station it goes to, so these name the others of the business, and no more. */
const NAMES_STATIONS = new Set(['GET /transfers/targets', 'GET /mart/transfers/destinations']);

/** Attacks one route, and says what went wrong. */
async function attackRoute(
  route: ServedRoute,
  caller: ApiClient,
  scope: Scope,
  own: Record<string, string>,
): Promise<string[]> {
  const failures: string[] = [];
  const missed = new Set<string>();
  const path = address(route, scope, missed);
  const reads = route.method === 'GET' || route.method === 'DELETE';
  probe.on = true;
  probe.seen = [];
  await caller.request(route.method, path, reads ? undefined : {});
  probe.on = false;
  const schemas = probe.seen as z.ZodType[];
  for (const mix of ['all', 'own station'] as const)
    for (const turn of [0, 1, 2]) {
      const sent = schemas.map((schema) =>
        sample(schema, {
          turn,
          id: (field) =>
            (mix === 'own station' && own[snake(field)]) || foreign(scope, field, missed),
        }),
      );
      const body = reads ? undefined : sent.at(-1);
      const asked = reads ? query(sent[0]) : sent.length > 1 ? query(sent[0]) : '';
      const response = await caller.request(route.method, asked ? `${path}?${asked}` : path, body);
      const text = await response.text();
      log(
        `${scope.where}\t${route.route}\t${mix} ${turn}\t${response.status}\t${text.slice(0, 160)}`,
      );
      const request = `${path}?${asked} ${JSON.stringify(body)}`;
      const leaked = [...new Set(text.match(/[0-9a-f]{8}-[0-9a-f-]{27}/g) ?? [])].filter(
        (id) => scope.rows.has(id) && !request.includes(id),
      );
      if (response.status >= 500)
        failures.push(`${route.route}: ${response.status} for ${request}`);
      if (leaked.length > 0 && !(scope.where === 'station_id' && NAMES_STATIONS.has(route.route)))
        failures.push(`${route.route}: shows ${leaked.join()} (${namesOf(scope, leaked)})`);
    }
  if (missed.size > 0) log(`MISSED\t${route.route}\t${[...missed].join()}`);
  return failures;
}

const namesOf = (scope: Scope, ids: string[]) =>
  [...scope.ids]
    .flatMap(([name, all]) => (ids.some((id) => all.includes(id)) ? [name] : []))
    .join();

async function attackTable(
  table: string,
  device: ApiClient,
  creator: string,
  scope: Scope,
  own: Record<string, string>,
): Promise<string[]> {
  const failures: string[] = [];
  const missed = new Set<string>();
  const upload = async (data: unknown) => {
    const id = freshId();
    const response = await device.post('/sync/upload', {
      entries: [
        {
          opId: id,
          op: 'PUT',
          table,
          id,
          data,
          createdAt: new Date().toISOString(),
          createdBy: creator,
        },
      ],
    });
    return { status: response.status, text: await response.text() };
  };
  probe.on = true;
  probe.seen = [];
  await upload({});
  probe.on = false;
  const schema = (probe.seen as z.ZodType[]).at(-1);
  if (!schema) log(`NO CONTRACT\t${table}`);
  for (const mix of ['all', 'own station'] as const)
    for (const turn of [0, 1, 2]) {
      const data = schema
        ? sample(schema, {
            turn,
            id: (field) => (mix === 'own station' && own[field]) || foreign(scope, field, missed),
          })
        : {
            pump_id: foreign(scope, 'pump_id'),
            out_of_service: 1,
            reason: 'x',
            till_session_id: foreign(scope, 'till_session_id'),
          };
      const { status, text } = await upload(data);
      log(`${scope.where}\tUPLOAD ${table}\t${mix} ${turn}\t${status}\t${text.slice(0, 260)}`);
      if (status >= 500) failures.push(`${table}: ${status} for ${JSON.stringify(data)}`);
    }
  if (missed.size > 0) log(`MISSED\t${table}\t${[...missed].join()}`);
  return failures;
}

async function attackAll(
  web: ApiClient,
  device: ApiClient,
  creator: string,
  scope: Scope,
  own: Record<string, string>,
): Promise<string[]> {
  const failures: string[] = [];
  let before = await fingerprint(scope);
  const unchanged = async (what: string) => {
    const now = await fingerprint(scope);
    const changed = now.filter((line) => !before.includes(line));
    if (changed.length > 0)
      failures.push(`${what} changed ${changed.map((line) => line.split(' ')[0]).join()}`);
    before = now;
  };
  for (const route of servedRoutes(app)) {
    if (route.access !== 'business' || route.guards.includes('PlatformAdminGuard')) continue;
    if (route.route === 'POST /sync/upload') continue;
    failures.push(...(await attackRoute(route, web, scope, own)));
    if (route.method !== 'GET') await unchanged(route.route);
  }
  for (const table of app.get(SyncHandlerRegistry).tables()) {
    failures.push(...(await attackTable(table, device, creator, scope, own)));
    await unchanged(`upload of ${table}`);
  }
  return failures;
}

it('NFR-04 another business’s ids in every field of every request change and show nothing of it', async () => {
  const own = { station_id: a.stationId };
  expect(await attackAll(owner, ownerDevice, a.owner.userId, business, own)).toEqual([]);
}, 300_000);

it('NFR-06 a manager’s request with another station’s ids in every field changes and shows nothing of it', async () => {
  const own = { station_id: a.stationId };
  expect(await attackAll(manager, managerDevice, a.manager.userId, station, own)).toEqual([]);
}, 300_000);
