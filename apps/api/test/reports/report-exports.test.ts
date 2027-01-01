// RPT-12 (P1.7 PR 1b): a report of more than 10,000 rows is made by the worker. The email links to a page, and only
// whoever asked gets the file there, for 7 days and while their role allows it.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type {
  ReportExportFile,
  ReportExportQueued,
  ReportExportStatus,
} from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { documentPath, EXPORT_ROW_LIMIT, tradingDayOf } from '@dip-ledger/domain';
import { MailService } from '../../src/mail/mail.service.js';
import { ReportExportQueue } from '../../src/reports/report-export-queue.js';
import { ReportExporter } from '../../src/reports/report-exporter.js';
import { ReportRegistry, type ReportDefinition } from '../../src/reports/report-registry.js';
import { StorageService } from '../../src/storage/storage.service.js';
import { JobsModule } from '../../src/worker.module.js';
import { bootApp, createWorld, signIn, type ApiClient, type World } from '../support/world.js';

const ROWS = EXPORT_ROW_LIMIT + 1;
/** A report made for this test only: one row too many, the last one telling. */
const long: ReportDefinition = {
  key: 'long-test-report',
  title: 'Long test report',
  description: 'For the test.',
  group: 'Sales and cash',
  kind: 'cash',
  features: ['forecourt.shifts'],
  build: async () => ({
    columns: [
      { key: 'n', label: 'Number', type: 'count' },
      { key: 'paid', label: 'Paid (₦)', type: 'naira' },
    ],
    rows: Array.from({ length: ROWS }, (_, n) => ({ n: String(n + 1), paid: '150050' })),
    totals: null,
    notes: [],
  }),
};

let app: INestApplication;
let worker: TestingModule;
let baseUrl: string;
let world: World;
let owner: ApiClient;
let manager: ApiClient;
let exporter: ReportExporter;
const day = tradingDayOf(new Date(), '06:00');
const DAY_MS = 86_400_000;

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  worker = await Test.createTestingModule({ imports: [JobsModule] }).compile();
  await worker.init();
  exporter = worker.get(ReportExporter);
});
afterAll(async () => {
  await worker?.close();
  await app?.close();
});
beforeEach(async () => {
  world = await createWorld(inject('testDatabase').adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  manager = await signIn(baseUrl, world.manager.email, world.tenantId);
  mail().length = 0;
});

const mail = () => worker.get(MailService).sent;
const read = async <T>(response: Response) => (await response.json()) as T;
const admin = (text: string, values: unknown[]) =>
  withClient(
    inject('testDatabase').adminUrl,
    async (client) => (await client.query(text, values)).rows,
  );

const ask = (client: ApiClient, more: object = {}) =>
  client.post('/reports/long-test-report/exports', { from: day, to: day, format: 'xlsx', ...more });
async function asked(client: ApiClient, more: object = {}) {
  const response = await ask(client, more);
  expect(response.status).toBe(201);
  return (await read<ReportExportQueued>(response)).exportId;
}
const make = (exportId: string, now?: Date) =>
  exporter.make({ tenantId: world.tenantId, exportId }, now);
const state = async (client: ApiClient, id: string) =>
  read<ReportExportStatus>(await client.get(`/reports/exports/${id}`));

describe('RPT-12 an export of more than 10,000 rows', () => {
  it('RPT-12 the worker can make every report the API offers', () => {
    const keys = (from: { get: (token: typeof ReportRegistry) => ReportRegistry }) =>
      from
        .get(ReportRegistry)
        .all()
        .map((each) => each.key)
        .sort();
    expect(keys(worker)).toEqual(keys(app));
    expect(keys(app).length).toBeGreaterThan(0);
  });

  describe('made in the background', () => {
    beforeAll(() => {
      for (const each of [app, worker]) each.get(ReportRegistry).register(long);
    });

    it('RPT-12 is emailed as the address of a page, which gives the whole file to whoever asked', async () => {
      const now = await owner.get(
        `/reports/long-test-report/export?from=${day}&to=${day}&format=xlsx`,
      );
      expect(now.status).toBe(400);
      expect(await now.json()).toMatchObject({ code: 'TOO_MANY_ROWS' });

      const response = await ask(owner);
      const { exportId, emailed } = await read<ReportExportQueued>(response);
      expect(emailed).toBe(true);
      expect(app.get(ReportExportQueue).captured).toContainEqual({
        name: 'make',
        tenantId: world.tenantId,
        exportId,
      });
      // Pressed again while it is made: the same file.
      expect(await asked(owner)).toBe(exportId);
      expect(await state(owner, exportId)).toMatchObject({ status: 'pending', expiresAt: null });
      expect((await owner.get(`/reports/exports/${exportId}/file`)).status).toBe(409);

      await make(exportId);
      // A job that runs twice sends nothing twice.
      await make(exportId);
      expect(mail()).toHaveLength(1);
      const [message] = mail();
      expect(message!.to).toBe(world.owner.email);
      expect(message!.text).toContain(`${process.env.APP_URL}/reports/exports/${exportId}`);
      // No address of the file itself, and no figure, in the email.
      expect(message!.text).not.toContain('X-Amz');
      expect(message!.text).not.toContain('1,500.50');

      const ready = await state(owner, exportId);
      expect(ready).toMatchObject({ status: 'ready', title: 'Long test report' });
      const kept = Date.parse(ready.expiresAt!) - Date.now();
      expect(kept).toBeGreaterThan(6.99 * DAY_MS);
      expect(kept).toBeLessThanOrEqual(7 * DAY_MS);
      const { url } = await read<ReportExportFile>(
        await owner.get(`/reports/exports/${exportId}/file`),
      );
      expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('300');
      const file = await fetch(url);
      expect(file.headers.get('content-disposition')).toBe(
        `attachment; filename="long-test-report-all-stations-${day}.xlsx"`,
      );
      const { unzipSync, strFromU8 } = await import('fflate');
      const sheet = strFromU8(
        unzipSync(new Uint8Array(await file.arrayBuffer()))['xl/worksheets/sheet1.xml']!,
      );
      expect(sheet).toContain(`<v>${ROWS}</v>`);
      expect(sheet.split('<v>1500.5</v>').length - 1).toBe(ROWS);
    });

    it('RPT-12 RPT-14 a forwarded link shows nobody else anything', async () => {
      const id = await asked(owner, { stationId: world.stationId });
      await make(id);
      for (const path of [`/reports/exports/${id}`, `/reports/exports/${id}/file`]) {
        expect((await manager.get(path)).status).toBe(404);
        expect((await fetch(`${baseUrl}${path}`)).status).toBe(401);
      }
    });

    it('RPT-12 a manager has their own station made, not the company, and loses it with the role', async () => {
      expect((await ask(manager)).status).toBe(403);
      expect((await ask(manager, { stationId: world.otherStationId })).status).toBe(403);
      const id = await asked(manager, { stationId: world.stationId });
      await make(id);
      expect((await manager.get(`/reports/exports/${id}/file`)).status).toBe(200);
      // Asked for, then no longer allowed before the worker came to it: nothing is made.
      const late = await asked(manager, { stationId: world.stationId, format: 'pdf' });
      await admin('UPDATE role_assignments SET revoked_at = now() WHERE membership_id = $1', [
        world.manager.membershipId,
      ]);
      await make(late);
      expect(
        await admin('SELECT status, filename FROM report_exports WHERE id = $1', [late]),
      ).toEqual([{ status: 'failed', filename: null }]);
      // The file that was ready is closed to them too.
      expect((await manager.get(`/reports/exports/${id}/file`)).status).toBe(403);
    });

    it('RPT-12 after 7 days the file is deleted and the page says so', async () => {
      const id = await asked(owner);
      await make(id);
      const { url } = await read<ReportExportFile>(await owner.get(`/reports/exports/${id}/file`));
      expect((await fetch(url)).status).toBe(200);
      await exporter.sweep(world.tenantId, new Date(Date.now() + 7 * DAY_MS - 60_000));
      expect((await fetch(url)).status).toBe(200);
      await exporter.sweep(world.tenantId, new Date(Date.now() + 7 * DAY_MS + 1000));
      expect((await fetch(url)).status).toBe(404);
      expect((await state(owner, id)).status).toBe('expired');
      expect((await owner.get(`/reports/exports/${id}/file`)).status).toBe(410);
    });

    it('NFR-22 the job that deletes old exports leaves the photos of records, also after 24 months', async () => {
      const storage = worker.get(StorageService);
      const photo = documentPath('terminal_summary', randomUUID(), randomUUID());
      await storage.put(world.tenantId, photo, new Uint8Array([0xff, 0xd8, 0xff]), 'image/jpeg');
      const id = await asked(owner);
      await make(id);
      await exporter.sweep(world.tenantId, new Date(Date.now() + 730 * DAY_MS));
      expect((await state(owner, id)).status).toBe('expired');
      expect(await storage.size(world.tenantId, photo)).toBe(3);
    });

    it('RPT-12 bad days and an unknown export are refused', async () => {
      expect((await ask(owner, { to: '2999-01-01' })).status).toBe(400);
      expect((await ask(owner, { from: '2026-01-01' })).status).toBe(400);
      expect((await owner.get(`/reports/exports/${randomUUID()}`)).status).toBe(404);
      expect((await owner.get('/reports/exports/not-an-id')).status).toBe(400);
    });
  });
});
