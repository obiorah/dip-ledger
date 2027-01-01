// DEV-08: what a device really downloads, asked of a running PowerSync with the sync config the app
// uses. Needs the seeded demo database and `pnpm sync:up`; it leaves the demo data as it found it. CI runs it too.
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withClient } from '@dip-ledger/db/testing';
import { SYNC_AUDIENCE, signJwt, syncSettingsFromEnv } from '../src/sync/sync-keys.js';
import { slowLink, type SlowLink } from './slow-link.js';

const envFile = new URL('../../../.env', import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);

const ONE_MBPS = 1_000_000;
const LATENCY_MS = 150;
const FIRST_SYNC_LIMIT_MS = 3 * 60_000;

interface Station {
  id: string;
  tenant_id: string;
}
interface Row {
  table: string;
  id: string;
  data: Record<string, unknown>;
}

const settings = syncSettingsFromEnv();
let link: SlowLink;
let keys: Server | undefined;
let stations: Station[];

/** The token POST /sync/token makes for a device at this station (its claims are tested there). */
function tokenFor(
  tenantId: string,
  stationIds: string[],
  overrides: Record<string, unknown> = {},
): string {
  const now = Math.floor(Date.now() / 1000);
  return signJwt(settings, {
    sub: randomUUID(),
    aud: SYNC_AUDIENCE,
    iat: now,
    exp: now + 600,
    tenant_id: tenantId,
    station_ids: stationIds,
    user_id: randomUUID(),
    device_id: randomUUID(),
    ...overrides,
  });
}

function open(token: string, signal?: AbortSignal): Promise<Response> {
  return fetch(`${link.url}/sync/stream`, {
    method: 'POST',
    headers: { authorization: `Token ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      buckets: [],
      include_checksum: true,
      raw_data: true,
      client_id: randomUUID(),
      streams: { include_defaults: true, subscriptions: [] },
    }),
    signal,
  });
}

/**
 * What an empty device holds when its first sync is complete. The stream is a history: a row that changed
 * comes once per change, so operations are applied in order, bucket by bucket, as a device does.
 */
async function firstSync(token: string): Promise<Row[]> {
  const stop = new AbortController();
  const response = await open(token, stop.signal);
  expect(response.status).toBe(200);
  const held = new Map<string, Row>();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    for await (const chunk of response.body!) {
      pending += decoder.decode(chunk as Uint8Array, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop()!;
      for (const line of lines.filter(Boolean)) {
        const message = JSON.parse(line) as {
          data?: {
            bucket: string;
            data: { op: string; object_type: string; object_id: string; data: string }[];
          };
          checkpoint_complete?: unknown;
        };
        for (const op of message.data?.data ?? []) {
          const key = `${message.data!.bucket} ${op.object_type} ${op.object_id}`;
          if (op.op === 'REMOVE') held.delete(key);
          if (op.op === 'PUT') {
            held.set(key, {
              table: op.object_type,
              id: op.object_id,
              data: JSON.parse(op.data) as Record<string, unknown>,
            });
          }
        }
        if (message.checkpoint_complete) return [...held.values()];
      }
    }
  } finally {
    stop.abort();
  }
  throw new Error('The stream ended before the first sync was complete');
}

beforeAll(async () => {
  stations = await withClient(process.env.DATABASE_ADMIN_URL!, async (admin) => {
    const result = await admin.query<Station>(
      `SELECT s.id, s.tenant_id FROM stations s JOIN tenants t ON t.id = s.tenant_id
       WHERE t.name LIKE '%(demo)' ORDER BY s.id`,
    );
    return result.rows;
  });
  // PowerSync checks tokens with the key at the API's address. Serve it when no API is running.
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ keys: [settings.jwk] }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) =>
      error.code === 'EADDRINUSE' ? resolve() : reject(error),
    );
    server.listen(4000, () => {
      keys = server;
      resolve();
    });
  });
  link = await slowLink(settings.endpoint, ONE_MBPS, LATENCY_MS);
  // PowerSync says it is ready a moment before its sync config is active, and answers PSYNC_S2302 until then.
  for (let tries = 0; tries < 50; tries += 1) {
    const stop = new AbortController();
    const response = await open(tokenFor(randomUUID(), [randomUUID()]), stop.signal);
    const starting = response.status === 500 && (await response.text()).includes('PSYNC_S2302');
    stop.abort();
    if (!starting) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
});

afterAll(async () => {
  await link?.close();
  keys?.close();
  keys?.closeAllConnections();
});

describe('DEV-08 what a device downloads', () => {
  it('DEV-08 gives each station its own business and station, and nothing of any other', async () => {
    // Two businesses, one of them with two stations: both kinds of leak could show.
    expect(new Set(stations.map((s) => s.tenant_id)).size).toBeGreaterThan(1);
    expect(stations.length).toBeGreaterThan(new Set(stations.map((s) => s.tenant_id)).size);

    for (const station of stations) {
      const rows = await firstSync(tokenFor(station.tenant_id, [station.id]));
      const idsOf = (table: string) => rows.filter((r) => r.table === table).map((r) => r.id);
      expect(idsOf('tenants')).toEqual([station.tenant_id]);
      expect(idsOf('stations')).toEqual([station.id]);
      // Holds for every table synced later, without naming it here.
      for (const row of rows) {
        if (row.table === 'tenants') continue;
        expect(row.data.tenant_id, `${row.table} names its tenant`).toBe(station.tenant_id);
        if (row.data.station_id) expect(row.data.station_id, row.table).toBe(station.id);
      }
    }
  });

  it('DEV-08 gives nothing of a station that belongs to another business', async () => {
    const own = stations[0]!;
    const other = stations.find((s) => s.tenant_id !== own.tenant_id)!;
    const rows = await firstSync(tokenFor(own.tenant_id, [other.id]));
    // The business's own company-wide rows still come; nothing of any station, and nothing of the other.
    expect(rows.filter((r) => r.table === 'stations' || r.data.station_id)).toEqual([]);
    expect(rows.filter((r) => r.table === 'tenants').map((r) => r.id)).toEqual([own.tenant_id]);
    for (const row of rows) {
      if (row.table !== 'tenants') expect(row.data.tenant_id, row.table).toBe(own.tenant_id);
    }
  });

  it('PLT-10 gives every station of a business the ids of its deactivated staff, and no one else’s', async () => {
    const people = await withClient(process.env.DATABASE_ADMIN_URL!, async (admin) => {
      const result = await admin.query<{ user_id: string; tenant_id: string }>(
        'SELECT user_id, tenant_id FROM memberships WHERE deactivated_at IS NOT NULL',
      );
      return result.rows;
    });
    expect(people.some((p) => stations.some((s) => s.tenant_id === p.tenant_id))).toBe(true);
    for (const station of stations) {
      const rows = await firstSync(tokenFor(station.tenant_id, [station.id]));
      expect(rows.filter((r) => r.table === 'memberships')).toEqual([]);
      const sent = rows.filter((r) => r.table === 'deactivated_staff').map((r) => r.data);
      for (const row of sent)
        expect(Object.keys(row).sort()).toEqual(['id', 'tenant_id', 'user_id']);
      expect(sent.map((row) => row.user_id).sort()).toEqual(
        people
          .filter((p) => p.tenant_id === station.tenant_id)
          .map((p) => p.user_id)
          .sort(),
      );
    }
  });

  it('SHF-11 SHF-15 gives a station its open and waiting shifts, and closed ones only for their reports', async () => {
    const open = `s.status <> 'closed'`;
    const reported = 's.off_device_at IS NULL';
    const tables = {
      shifts: reported,
      shift_nozzles: reported,
      fuel_sales: open,
      shift_price_readings: open,
      pump_tests: open,
      shift_closings: reported,
      shift_closing_segments: reported,
      shift_declarations: reported,
      shift_decisions: reported,
    };
    for (const station of stations) {
      const rows = await firstSync(tokenFor(station.tenant_id, [station.id]));
      const wanted = await withClient(process.env.DATABASE_ADMIN_URL!, async (admin) => {
        const ids = async ([table, kept]: [string, string]) => {
          const result = await admin.query<{ id: string }>(
            table === 'shifts'
              ? `SELECT s.id FROM shifts s WHERE s.station_id = $1 AND ${kept}`
              : `SELECT r.id FROM ${table} r JOIN shifts s ON s.id = r.shift_id
                 WHERE s.station_id = $1 AND ${kept}`,
            [station.id],
          );
          return result.rows.map((row) => row.id).sort();
        };
        return Object.fromEntries(
          await Promise.all(
            Object.entries(tables).map(async (table) => [table[0], await ids(table)] as const),
          ),
        );
      });
      for (const table of Object.keys(tables)) {
        const sent = rows.filter((r) => r.table === table).map((r) => r.id);
        expect(sent.sort(), table).toEqual(wanted[table]);
      }
    }
  });

  it('NOT-01 gives a person their own inbox and what they read, and nobody else’s', async () => {
    // A business of its own: notifications can't be deleted afterwards, and the demo's inboxes stay as they are.
    const [tenantId, me, other] = [randomUUID(), randomUUID(), randomUUID()];
    const ids = { mine: randomUUID(), hidden: randomUUID(), theirs: randomUUID() };
    await withClient(process.env.DATABASE_ADMIN_URL!, async (admin) => {
      await admin.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, 'Sync test']);
      for (const userId of [me, other]) {
        await admin.query('INSERT INTO users (id, name, email) VALUES ($1, $2, $3)', [
          userId,
          'Sync test',
          `${userId}@example.com`,
        ]);
        await admin.query('INSERT INTO memberships (tenant_id, user_id) VALUES ($1, $2)', [
          tenantId,
          userId,
        ]);
      }
      for (const [id, userId, inApp] of [
        [ids.hidden, me, false],
        [ids.theirs, other, true],
        [ids.mine, me, true],
      ] as const) {
        await admin.query(
          `INSERT INTO notifications (id, tenant_id, user_id, type, entity_type, entity_id, params, in_app, dedupe_key)
           VALUES ($1, $2, $3, 'long_shift', 'shift', $1, '{}', $4, 'sync-test:' || $1::uuid::text)`,
          [id, tenantId, userId, inApp],
        );
        await admin.query(
          `INSERT INTO notification_reads (id, tenant_id, user_id, notification_id, read_at)
           VALUES ($1, $2, $3, $1, now())`,
          [id, tenantId, userId],
        );
      }
    });
    const sent = async (userId: string) =>
      (await firstSync(tokenFor(tenantId, [randomUUID()], { sub: userId, user_id: userId })))
        .filter((row) => row.table.startsWith('notification'))
        .map((row) => [row.table, row.id, row.data.user_id])
        .sort();
    // PowerSync copies a change a moment after it is committed. `theirs` and `hidden` went in first.
    await expect
      .poll(() => sent(me), { timeout: 60_000, interval: 1000 })
      .toEqual(
        [
          ['notification_reads', ids.hidden, me],
          ['notification_reads', ids.mine, me],
          ['notifications', ids.mine, me],
        ].sort(),
      );
    expect(await sent(randomUUID())).toEqual([]);
  });

  it('BR-PRC-02 gives a device the prices still to come, and no cancelled one', async () => {
    // A business of its own: prices can't be deleted afterwards.
    const [tenantId, userId, coming, cancelled] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    const effectiveAt = new Date(Date.now() + 86_400_000);
    await withClient(process.env.DATABASE_ADMIN_URL!, async (admin) => {
      await admin.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, 'Sync test']);
      await admin.query('INSERT INTO users (id, name, email) VALUES ($1, $2, $3)', [
        userId,
        'Sync test',
        `${userId}@example.com`,
      ]);
      // The cancelled one goes in first, so it would be there when the other one is.
      for (const [id, priceKobo, cancelledAt] of [
        [cancelled, '97000', new Date()],
        [coming, '98000', null],
      ] as const)
        await admin.query(
          `INSERT INTO prices (id, tenant_id, product_id, price_kobo, effective_at, set_by, cancelled_at, cancelled_by)
           SELECT $1, $2, p.id, $3, $4, $5, $6::timestamptz, CASE WHEN $6::timestamptz IS NULL THEN NULL ELSE $5::uuid END
             FROM products p WHERE p.tenant_id = $2 AND p.preset_key = 'PMS'`,
          [id, tenantId, priceKobo, effectiveAt, userId, cancelledAt],
        );
    });
    const sent = async () =>
      (await firstSync(tokenFor(tenantId, [randomUUID()])))
        .filter((row) => row.table === 'prices')
        .map((row) => [
          row.id,
          String(row.data.price_kobo),
          Date.parse(String(row.data.effective_at)),
        ]);
    await expect
      .poll(sent, { timeout: 60_000, interval: 1000 })
      .toEqual([[coming, '98000', effectiveAt.getTime()]]);
  });

  it('DEV-08 refuses a device without a valid, current token', async () => {
    const { id, tenant_id } = stations[0]!;
    const past = Math.floor(Date.now() / 1000) - 3600;
    const [header, , signature] = tokenFor(tenant_id, [id]).split('.');
    const other = stations.find((s) => s.tenant_id !== tenant_id)!;
    const [, otherClaims] = tokenFor(other.tenant_id, [other.id]).split('.');
    for (const token of [
      '',
      tokenFor(tenant_id, [id], { iat: past, exp: past + 600 }),
      tokenFor(tenant_id, [id], { aud: 'something-else' }),
      `${header}.${otherClaims}.${signature}`,
    ]) {
      const response = await open(token);
      await response.body?.cancel();
      expect(response.status).toBe(401);
    }
  });

  // The first demo station is pilot-sized: 3,000 mart items with prices (SET-08).
  it('DEV-08 completes a first sync within 3 minutes at 1 Mbps', async () => {
    const station = stations[0]!;
    const before = link.received();
    const started = Date.now();
    const rows = await firstSync(tokenFor(station.tenant_id, [station.id]));
    const took = Date.now() - started;
    expect(rows.filter((r) => r.table === 'products').length).toBeGreaterThanOrEqual(3000);
    console.log(`First sync: ${rows.length} rows, ${link.received() - before} bytes, ${took} ms`);
    expect(took).toBeLessThan(FIRST_SYNC_LIMIT_MS);
  });
});
