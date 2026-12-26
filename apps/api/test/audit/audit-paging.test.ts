// PLT-13: the audit log in pages on screen, and every matching entry in the CSV, for more than 1,000 entries.
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { withClient } from '@dip-ledger/db/testing';
import { bootApp, createWorld, signIn, type ApiClient, type World } from '../support/world.js';

let app: INestApplication;
let baseUrl: string;
let world: World;
let owner: ApiClient;
let manager: ApiClient;

const ACTION = 'paging.check';
const AT_STATION = 600;
const AT_OTHER = 450;
const NO_STATION = 150;
const ALL = AT_STATION + AT_OTHER + NO_STATION;

interface Page {
  entries: { seq: string; stationId: string | null; serverAt: string }[];
  total: number;
  newer: string | null;
  older: string | null;
}

async function page(client: ApiClient, query: string): Promise<Page> {
  const response = await client.get(`/audit-log?action=${ACTION}${query}`);
  expect(response.status).toBe(200);
  return (await response.json()) as Page;
}

async function walk(client: ApiClient): Promise<Page[]> {
  const pages = [await page(client, '')];
  while (pages.at(-1)!.older) pages.push(await page(client, `&before=${pages.at(-1)!.older}`));
  return pages;
}

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  const { adminUrl } = inject('testDatabase');
  world = await createWorld(adminUrl, { label: 'audit-paging' });
  // 1,200 entries over the stations; two by two they share a server time to the microsecond, so the
  // pages must use seq as well to keep their order.
  await withClient(adminUrl, (admin) =>
    admin.query(
      `INSERT INTO audit_log (tenant_id, action, entity_type, station_id, after, server_at)
       SELECT $1, $2, 'check', CASE WHEN i < $5 THEN $3::uuid WHEN i < $5 + $6 THEN $4::uuid END,
              jsonb_build_object('i', i, 'note', 'a, b'),
              timestamptz '2026-11-01 08:00:00.123456+00' - (i / 2) * interval '1 second'
       FROM generate_series(0, $7 - 1) AS i`,
      [world.tenantId, ACTION, world.stationId, world.otherStationId, AT_STATION, AT_OTHER, ALL],
    ),
  );
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  manager = await signIn(baseUrl, world.manager.email, world.tenantId);
});

afterAll(() => app?.close());

describe('PLT-13 audit log paging and full export', () => {
  it('PLT-13 shows 50 at a time with the total, and Older reaches every entry once, newest first', async () => {
    const pages = await walk(owner);
    expect(pages[0]!.total).toBe(ALL);
    expect(pages[0]!.newer).toBeNull();
    expect(pages).toHaveLength(Math.ceil(ALL / 50));
    expect(pages.slice(0, -1).every((p) => p.entries.length === 50)).toBe(true);
    expect(pages.at(-1)!.older).toBeNull();
    const seen = pages.flatMap((p) => p.entries);
    expect(seen).toHaveLength(ALL);
    expect(new Set(seen.map((entry) => entry.seq)).size).toBe(ALL);
    const order = seen.map((entry) => [Date.parse(entry.serverAt), BigInt(entry.seq)] as const);
    for (let i = 1; i < order.length; i++) {
      const [at, seq] = order[i]!;
      const [prevAt, prevSeq] = order[i - 1]!;
      expect(at < prevAt || (at === prevAt && seq < prevSeq)).toBe(true);
    }
  });

  it('PLT-13 Newer goes back to the page before, and a new entry does not shift the pages', async () => {
    const first = await page(owner, '');
    const second = await page(owner, `&before=${first.older}`);
    const third = await page(owner, `&before=${second.older}`);
    const back = await page(owner, `&after=${third.newer}`);
    expect(back.entries.map((e) => e.seq)).toEqual(second.entries.map((e) => e.seq));
    expect((await page(owner, `&after=${back.newer}`)).newer).toBeNull();

    await withClient(inject('testDatabase').adminUrl, (admin) =>
      admin.query(
        `INSERT INTO audit_log (tenant_id, action, entity_type, station_id) VALUES ($1, $2, 'check', $3)`,
        [world.tenantId, ACTION, world.stationId],
      ),
    );
    const again = await page(owner, `&before=${first.older}`);
    expect(again.entries.map((e) => e.seq)).toEqual(second.entries.map((e) => e.seq));
    expect(again.total).toBe(ALL + 1);
  });

  it('PLT-13 the CSV holds every entry that matches, in batches, not only the first page', async () => {
    const response = await owner.get(`/audit-log?action=${ACTION}&format=csv`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/csv');
    const [header, ...rows] = (await response.text()).trim().split('\r\n');
    expect(header!.split(',')[0]).toBe('seq');
    // Every entry above and the one added by the test before, each once.
    expect(rows).toHaveLength(ALL + 1);
    expect(new Set(rows.map((row) => row.split(',')[0])).size).toBe(ALL + 1);
  });

  it('PLT-13 a station manager pages and exports only the entries of their stations', async () => {
    const pages = await walk(manager);
    const seen = pages.flatMap((p) => p.entries);
    expect(pages[0]!.total).toBe(AT_STATION + 1);
    expect(seen).toHaveLength(AT_STATION + 1);
    expect(seen.every((entry) => entry.stationId === world.stationId)).toBe(true);

    const csv = await (await manager.get(`/audit-log?action=${ACTION}&format=csv`)).text();
    const rows = csv.trim().split('\r\n').slice(1);
    expect(rows).toHaveLength(AT_STATION + 1);
    expect(rows.every((row) => row.split(',')[6] === world.stationId)).toBe(true);
  });

  it('PLT-13 refuses a made-up page and asking for older and newer at once', async () => {
    expect((await owner.get('/audit-log?before=yesterday')).status).toBe(400);
    const first = await page(owner, '');
    expect((await owner.get(`/audit-log?before=${first.older}&after=${first.older}`)).status).toBe(
      400,
    );
  });

  it('PLT-13 a page that names a date or seq that cannot exist is a 400, not a 500', async () => {
    for (const cursor of [
      '2026-99-99T00:00:00.000000Z~1',
      '2026-02-30T10:00:00.000000Z~1',
      '2026-12-01T25:00:00.000000Z~1',
      '2026-12-01T10:00:00.000000Z~9999999999999999999',
    ]) {
      expect((await owner.get(`/audit-log?before=${cursor}`)).status).toBe(400);
      expect((await owner.get(`/audit-log?after=${cursor}`)).status).toBe(400);
      expect((await owner.get(`/audit-log?format=csv&before=${cursor}`)).status).toBe(400);
    }
  });
});
