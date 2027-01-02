// PLT-11 audit fields, PLT-12 append-only audit log, PLT-13 search and CSV export, PLT-14 settings.
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { withClient } from '@dip-ledger/db/testing';
import { tradingDayBounds, tradingDayOf } from '@dip-ledger/domain';
import { DeliveryService } from '../../src/notifications/delivery.service.js';
import { JobQueue } from '../../src/notifications/job-queue.js';
import { JobsModule } from '../../src/worker.module.js';
import { bootApp, createWorld, signIn, type ApiClient, type World } from '../support/world.js';

let app: INestApplication;
let baseUrl: string;
const { adminUrl } = inject('testDatabase');
let world: World;
let owner: ApiClient;

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  world = await createWorld(inject('testDatabase').adminUrl, { label: 'audit' });
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
});

afterAll(() => app?.close());

interface Entry {
  seq: string;
  action: string;
  userId: string;
  stationId: string | null;
  entityType: string;
  entityId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  serverAt: string;
}

async function entries(query = ''): Promise<Entry[]> {
  const response = await owner.get(`/audit-log${query}`);
  expect(response.status).toBe(200);
  return ((await response.json()) as { entries: Entry[] }).entries;
}

describe('PLT-14 company settings', () => {
  it('PLT-14 the owner reads and changes the company settings', async () => {
    const settings = await (await owner.get('/settings')).json();
    expect(settings).toMatchObject({
      name: world.name,
      tradingDayStart: expect.any(String),
      deviceIdleMinutes: 5,
    });

    const change = {
      address: '12 Marina Road, Lagos',
      rcNumber: 'RC123456',
      tin: '12345678-0001',
      tradingDayStart: '06:00',
      receiptFooter: 'Thank you for buying',
    };
    const updated = await owner.patch('/settings', change);
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject(change);
    expect(await (await owner.get('/settings')).json()).toMatchObject(change);
  });

  it('PLT-14 the owner changes the business name and how money is shown', async () => {
    const was = await (await owner.get('/settings')).json();
    const shown = was.currencyDisplay === 'code' ? 'symbol' : 'code';
    const change = { name: `${world.name} Energy`, currencyDisplay: shown };
    expect((await owner.patch('/settings', change)).status).toBe(200);
    expect(await (await owner.get('/settings')).json()).toMatchObject(change);
  });

  it('PLT-14 a new day start counts from the next trading day, and no record moves', async () => {
    const settings = async () => (await owner.get('/settings')).json();
    const today = tradingDayOf(new Date(), '06:00');
    const tomorrow = tradingDayOf(tradingDayBounds(today, '06:00').to, '06:00');
    const old = tradingDayBounds('2026-12-01', '06:00');
    const response = await owner.patch('/settings', { tradingDayStart: '08:30' });
    expect(response.status).toBe(200);
    const after = await settings();
    expect(after).toMatchObject({
      tradingDayStart: '06:00',
      nextDayStart: { from: tomorrow, start: '08:30' },
    });
    expect(tradingDayBounds('2026-12-01', after.tradingDays)).toEqual(old);
    // PLT-13: the entry names the day it counts from. The phones keep the old one until then.
    const [entry] = await entries('?action=settings.update');
    expect(entry).toMatchObject({
      before: { tradingDayStart: '06:00' },
      after: { tradingDayStart: `08:30 from ${tomorrow}` },
    });
    const given = () =>
      withClient(adminUrl, async (admin) => {
        const { rows } = await admin.query<{ start: string }>(
          'SELECT trading_day_start::text AS start FROM tenants WHERE id = $1',
          [world.tenantId],
        );
        return rows[0]!.start;
      });
    expect(await given()).toBe('06:00:00');
    expect(app.get(JobQueue).captured).toContainEqual(
      expect.objectContaining({ name: 'tanks', tenantId: world.tenantId }),
    );

    // The worker comes back when it begins, and gives it to the phones.
    const worker = await Test.createTestingModule({ imports: [JobsModule] }).compile();
    try {
      const delivery = worker.get(DeliveryService);
      await delivery.tanks(world.tenantId);
      expect(await given()).toBe('06:00:00');
      await delivery.tanks(world.tenantId, new Date(tradingDayBounds(tomorrow, '06:00').from));
      expect(await given()).toBe('08:30:00');
    } finally {
      await worker.close();
    }
    // Taken back before it began.
    await owner.patch('/settings', { tradingDayStart: '06:00' });
    expect(await settings()).toMatchObject({
      tradingDayStart: '06:00',
      nextDayStart: null,
      tradingDays: '06:00',
    });
    expect(await given()).toBe('06:00:00');
  });

  it('PLT-14 rejects unknown or invalid settings', async () => {
    expect((await owner.patch('/settings', { plan: 'enterprise' })).status).toBe(400);
    expect((await owner.patch('/settings', { tradingDayStart: '25:00' })).status).toBe(400);
  });

  it('PLT-14 every member can read settings; only those with the permission change them', async () => {
    const attendant = await signIn(baseUrl, world.attendant.email, world.tenantId);
    expect((await attendant.get('/settings')).status).toBe(200);
    expect((await attendant.patch('/settings', { receiptFooter: 'x' })).status).toBe(403);
  });

  it('PLT-14 the logo is uploaded through a presigned URL under the tenant prefix', async () => {
    const upload = await (
      await owner.post('/settings/logo-upload', { contentType: 'image/png' })
    ).json();
    expect(upload.key).toMatch(/^branding\/logo-[0-9a-f-]{36}\.png$/);
    expect(upload.uploadUrl).toContain(`${world.tenantId}/branding/`);
    const send = (type: string, body: BodyInit) =>
      fetch(upload.uploadUrl, { method: 'PUT', headers: { 'content-type': type }, body });
    const use = async () => (await owner.post('/settings/logo', { key: upload.key })).status;
    // NFR-04: nothing there yet, a file of another type, and one that only says it is a picture.
    expect(await use()).toBe(400);
    expect((await send('text/html', '<p>Hello</p>')).status).toBe(403);
    expect((await send('image/png', '<p>Hello</p>')).status).toBe(200);
    expect(await use()).toBe(400);
    expect((await send('image/png', PNG)).status).toBe(200);
    expect(await use()).toBe(204);
    expect((await owner.post('/settings/logo', { key: 'other/../../file.png' })).status).toBe(400);
    expect((await (await owner.get('/settings')).json()).logo).toBe(upload.key);
  });
});

const PNG = Buffer.from('89504e470d0a1a0a0000000d', 'hex');

describe('PLT-11 PLT-12 audit entries', () => {
  it('PLT-11 a change writes who, when, where, what, before and after', async () => {
    await owner.patch('/settings', { receiptFooter: 'Audit me' });
    const [entry] = await entries('?action=settings.update&limit=1');
    expect(entry).toMatchObject({
      action: 'settings.update',
      userId: world.owner.userId,
      entityType: 'tenant',
      entityId: world.tenantId,
      after: { receiptFooter: 'Audit me' },
    });
    expect(entry!.before).toHaveProperty('receiptFooter');
    expect(Date.parse(entry!.serverAt)).toBeGreaterThan(Date.now() - 60_000);
  });

  it('PLT-12 app_user cannot change or delete audit entries', async () => {
    const { appUrl } = inject('testDatabase');
    await withClient(appUrl, async (app) => {
      await app.query('BEGIN');
      await app.query(`SELECT set_config('app.tenant_id', $1, true)`, [world.tenantId]);
      await expect(app.query(`UPDATE audit_log SET action = 'tampered'`)).rejects.toMatchObject({
        code: '42501',
      });
      await app.query('ROLLBACK');
      await app.query('BEGIN');
      await app.query(`SELECT set_config('app.tenant_id', $1, true)`, [world.tenantId]);
      await expect(app.query('DELETE FROM audit_log')).rejects.toMatchObject({ code: '42501' });
      await app.query('ROLLBACK');
    });
  });

  it('PLT-12 even the table owner cannot change an audit entry', async () => {
    const { ownerUrl } = inject('testDatabase');
    await withClient(ownerUrl, async (db) => {
      // FORCE RLS applies to the owner too: without a tenant it sees no rows, so the statements would
      // touch nothing and prove nothing. Set the tenant so they reach real rows and the guard fires.
      await db.query(`SELECT set_config('app.tenant_id', $1, false)`, [world.tenantId]);
      const visible = await db.query(
        'SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1',
        [world.tenantId],
      );
      expect(visible.rows[0].n).toBeGreaterThan(0);
      await expect(
        db.query(`UPDATE audit_log SET action = 'tampered' WHERE tenant_id = $1`, [world.tenantId]),
      ).rejects.toThrow();
      await expect(
        db.query('DELETE FROM audit_log WHERE tenant_id = $1', [world.tenantId]),
      ).rejects.toThrow();
    });
  });
});

describe('PLT-13 audit search and export', () => {
  it('PLT-13 filters by action, user, station and time', async () => {
    const all = await entries();
    expect(all.length).toBeGreaterThan(1);
    const seeded = await entries(`?action=${world.auditAction}`);
    expect(seeded.map((entry) => entry.action)).toEqual([world.auditAction]);
    expect((await entries(`?userId=${world.manager.userId}`)).length).toBe(0);
    expect(
      (await entries(`?stationId=${world.stationId}`)).every(
        (entry) => entry.stationId === world.stationId,
      ),
    ).toBe(true);
    const future = new Date(Date.now() + 3_600_000).toISOString();
    expect(await entries(`?from=${encodeURIComponent(future)}`)).toEqual([]);
    // Newest first.
    const seqs = all.map((entry) => BigInt(entry.seq));
    expect([...seqs].sort((a, b) => (a > b ? -1 : 1))).toEqual(seqs);
  });

  it('PLT-13 filters by entity, its kind and the one record', async () => {
    await owner.patch('/settings', { receiptFooter: 'Find me by entity' });
    const ofTenant = await entries('?entityType=tenant');
    expect(ofTenant.length).toBeGreaterThan(0);
    expect(new Set(ofTenant.map((entry) => entry.entityType))).toEqual(new Set(['tenant']));
    expect((await entries()).some((entry) => entry.entityType !== 'tenant')).toBe(true);
    const one = await entries(`?entityType=tenant&entityId=${world.tenantId}`);
    expect(one).toEqual(ofTenant);
    expect(await entries(`?entityType=tenant&entityId=${world.stationId}`)).toEqual([]);
  });

  it('PLT-13 the date range has an end: entries from it on are left out', async () => {
    await owner.patch('/settings', { receiptFooter: 'After the end' });
    const [last] = await entries('?action=settings.update&limit=1');
    const until = (at: number) =>
      entries(`?action=settings.update&to=${encodeURIComponent(new Date(at).toISOString())}`);
    const seqs = (list: Entry[]) => list.map((entry) => entry.seq);
    const at = Date.parse(last!.serverAt);
    expect(seqs(await until(at + 1000))).toContain(last!.seq);
    expect(seqs(await until(at))).not.toContain(last!.seq);
  });

  it('PLT-13 exports the search as CSV, safe to open in a spreadsheet', async () => {
    await owner.patch('/settings', { receiptFooter: '=HYPERLINK("http://evil")' });
    const response = await owner.get('/audit-log?format=csv&action=settings.update');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/csv');
    expect(response.headers.get('content-disposition')).toContain('attachment');
    const csv = await response.text();
    const [header, ...rows] = csv.trim().split(/\r?\n/);
    expect(header).toContain('action');
    expect(rows.length).toBeGreaterThan(0);
    expect(csv).not.toMatch(/(^|,)"?=HYPERLINK/m);
  });

  it('PLT-13 a station manager sees only entries for their stations', async () => {
    const manager = await signIn(baseUrl, world.manager.email, world.tenantId);
    const response = await manager.get('/audit-log');
    expect(response.status).toBe(200);
    const { entries: seen } = (await response.json()) as { entries: Entry[] };
    expect(seen.map((entry) => entry.action)).toContain(world.auditAction);
    expect(seen.every((entry) => entry.stationId === world.stationId)).toBe(true);
  });
});
