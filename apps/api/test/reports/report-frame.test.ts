// RPT-07, RPT-12, RPT-14, NFR-15 (P1.7 PR 1): the Reports list and the frame every report shares, proved with
// the payment mix. It reads the day as Home does, so the two agree to the kobo.
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { unzipSync } from 'fflate';
import sharp from 'sharp';
import {
  reportTables,
  type Overview,
  type ReportDocument,
  type ReportListItem,
} from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { uuidv7 } from '@dip-ledger/domain';
import {
  bootApp,
  createWorld,
  deviceClient,
  signIn,
  type ApiClient,
  type World,
} from '../support/world.js';
import { StorageService } from '../../src/storage/storage.service.js';
import { minutesIntoOneDay, testNow } from '../support/clock.js';

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;
let world: World;
let owner: ApiClient;
let manager: ApiClient;
let attendant: ApiClient;
let nozzle: string;
let day: string;

const MINUTE = 60_000;
const start = testNow() - 30 * MINUTE;
let moved = 0;
const at = (minutes: number) => new Date(start + (minutes + moved) * MINUTE);

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
});
afterAll(() => app?.close());

const read = async <T>(response: Response) => (await response.json()) as T;
async function made(path: string, body: object) {
  const response = await owner.post(path, body);
  if (response.status !== 201) throw new Error(`${response.status} ${await response.text()}`);
  return (await read<{ id: string }>(response)).id;
}
const rows = <T extends object>(text: string, values: unknown[] = [world.tenantId]) =>
  withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);

async function put(table: string, minute: number, data: object) {
  const id = uuidv7(at(minute).getTime(), randomBytes(10));
  const response = await attendant.post('/sync/upload', {
    entries: [
      {
        opId: randomBytes(8).toString('hex'),
        op: 'PUT',
        table,
        id,
        data,
        createdAt: at(minute).toISOString(),
        createdBy: world.attendant.userId,
      },
    ],
  });
  const body = await read<{ results: { status: string }[] }>(response);
  expect(body.results[0]).toMatchObject({ status: 'applied' });
  return id;
}
/** 10 litres at ₦950. */
const sale = (minute: number, shiftId: string, method: string) =>
  put('fuel_sales', minute, {
    shift_id: shiftId,
    nozzle_id: nozzle,
    entered_as: 'litres',
    quantity_milli: '10000',
    unit_price_kobo: '95000',
    amount_kobo: '950000',
    method,
  });

const mix = (client: ApiClient, query: string) => client.get(`/reports/payment-mix?${query}`);

beforeEach(async () => {
  moved = minutesIntoOneDay(start, 0, 5);
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  manager = await signIn(baseUrl, world.manager.email, world.tenantId);
  attendant = await deviceClient(baseUrl, world, world.attendant);
  const { products } = await read<{ products: { id: string; presetKey: string }[] }>(
    await owner.get('/products'),
  );
  const pms = products.find((product) => product.presetKey === 'PMS')!.id;
  const tankId = await made(`/stations/${world.stationId}/tanks`, {
    name: 'Tank 1',
    productId: pms,
    capacityMilli: '33000000',
  });
  await made(`/stations/${world.stationId}/pumps`, {
    name: 'Pump 1',
    nozzles: [{ name: 'A', tankId, startingMeter: '1000.50' }],
  });
  const station = await read<{ pumps: { nozzles: { id: string }[] }[] }>(
    await owner.get(`/stations/${world.stationId}`),
  );
  nozzle = station.pumps[0]!.nozzles[0]!.id;
  await rows(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
     VALUES ($1, $2, 95000, $3, $4)`,
    [world.tenantId, pms, new Date(start - 3 * 86_400_000), world.owner.userId],
  );
  // One open shift: ₦9,500 each by cash, card and transfer.
  const shiftId = await put('shifts', 0, {
    attendant_id: world.attendant.userId,
    mode: 'per_transaction',
    nozzles: JSON.stringify([
      { nozzle_id: nozzle, opening_meter: '1000.50', previous_meter: '1000.50' },
    ]),
  });
  await sale(1, shiftId, 'cash');
  await sale(2, shiftId, 'card');
  await sale(3, shiftId, 'transfer');
  day = (
    await rows<{ day: string }>('SELECT trading_day::text AS day FROM shifts WHERE id = $1', [
      shiftId,
    ])
  )[0]!.day;
});

describe('RPT-07 the payment mix', () => {
  it('RPT-07 RPT-13 gives each method and its share by station and day, as Home has them', async () => {
    const response = await mix(owner, `stationId=${world.stationId}&from=${day}&to=${day}`);
    expect(response.status).toBe(200);
    const report = await read<ReportDocument>(response);
    expect(report).toMatchObject({
      key: 'payment-mix',
      title: 'Payment mix',
      stationName: 'Main',
      stationId: world.stationId,
      from: day,
      to: day,
    });
    expect(report.businessName).toMatch(/^Business /);
    expect(Date.parse(report.asAt)).not.toBeNaN();
    expect(report.rows).toEqual([
      {
        day,
        station: 'Main',
        cash: '950000',
        card: '950000',
        transfer: '950000',
        account: null,
        total: '2850000',
        cashShare: '3333',
        cardShare: '3333',
        transferShare: '3333',
      },
    ]);
    expect(report.totals).toMatchObject({ station: 'Total', total: '2850000', account: null });
    expect(report.notes[0]).toBe('Not final: 1 shift open.');
    // The same figures as Home's.
    const home = await read<Overview>(await owner.get(`/overview?tradingDay=${day}`));
    const main = home.stations.find((each) => each.stationId === world.stationId)!;
    expect(main.totals.paid).toEqual({
      cashKobo: report.rows[0]!.cash,
      cardKobo: report.rows[0]!.card,
      transferKobo: report.rows[0]!.transfer,
    });
  });

  it('RPT-07 every station together: a station with no shift is "Not recorded", never ₦0.00', async () => {
    const report = await read<ReportDocument>(await mix(owner, `from=${day}&to=${day}`));
    expect(report.stationName).toBe('All stations');
    expect(report.rows.map((row) => row.station)).toEqual(['Main', 'Other']);
    expect(report.rows[1]).toMatchObject({ cash: null, total: null, cashShare: null });
    expect(report.totals).toMatchObject({ total: '2850000' });
  });
});

describe('RPT-13 what is not recorded', () => {
  it('RPT-13 RPT-05 no report shows 0 for a station with nothing recorded', async () => {
    const list = await read<ReportListItem[]>(await owner.get('/reports'));
    expect(list.length).toBeGreaterThan(10);
    const zeros: string[] = [];
    for (const { key } of list) {
      const response = await owner.get(
        `/reports/${key}?stationId=${world.otherStationId}&from=${day}&to=${day}`,
      );
      expect(response.status, key).toBe(200);
      const report = await read<ReportDocument>(response);
      for (const { title, columns, rows: lines, totals } of reportTables(report))
        for (const line of [...lines, ...(totals ? [totals] : [])])
          for (const column of columns)
            if (['naira', 'quantity', 'share'].includes(column.type) && line[column.key] === '0')
              zeros.push(`${key}, ${title}: ${column.label}`);
    }
    expect(zeros).toEqual([]);
  });

  it('EXP1-05 RPT-05 beside a station with figures, one with none is "Not recorded" on every line', async () => {
    const report = await read<ReportDocument>(
      await owner.get(`/reports/station-profit?from=${day}&to=${day}`),
    );
    expect(report.columns.map(({ label }) => label)).toContain('Other (₦)');
    expect(new Set(report.rows.map((row) => row.amount1))).toEqual(new Set([null]));
  });

  it('RPT-01 RPT-13 Home says so too: no shift and no till is no ₦0.00 of sales', async () => {
    const home = await read<Overview>(await owner.get(`/overview?tradingDay=${day}`));
    const other = home.stations.find((each) => each.stationId === world.otherStationId)!;
    expect(other.figures).toMatchObject({
      fuelRecorded: false,
      shopKobo: null,
      toLodgeKobo: null,
    });
    expect(home.figures).toMatchObject({ fuelRecorded: true, shopKobo: null });
  });
});

describe('RPT-10 NFR-25 the logo on a file', () => {
  const key = 'branding/logo-test.png';
  const storage = () => app.get(StorageService);
  const pictures = async () => {
    const response = await owner.get(
      `/reports/payment-mix/export?from=${day}&to=${day}&format=xlsx`,
    );
    expect(response.status).toBe(200);
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
    const pdf = await owner.get(`/reports/payment-mix/export?from=${day}&to=${day}&format=pdf`);
    expect(pdf.status).toBe(200);
    return {
      xlsx: Object.keys(files).some((name) => name.startsWith('xl/media/')),
      pdf: Buffer.from(await pdf.arrayBuffer()).includes('/Subtype /Image'),
    };
  };
  const setLogo = () => rows('UPDATE tenants SET logo = $2 WHERE id = $1', [world.tenantId, key]);

  it('RPT-10 NFR-25 a business that has set a logo has it on Excel and PDF', async () => {
    expect(await pictures()).toEqual({ xlsx: false, pdf: false });
    const png = await sharp({
      create: { width: 900, height: 300, channels: 3, background: '#0a5' },
    })
      .png()
      .toBuffer();
    await storage().put(world.tenantId, key, png, 'image/png');
    await setLogo();
    expect(await pictures()).toEqual({ xlsx: true, pdf: true });
  });

  it('RPT-10 a logo that is gone or broken never stops a report: the name stays', async () => {
    await setLogo();
    expect(await pictures()).toEqual({ xlsx: false, pdf: false });
    await storage().put(world.tenantId, key, Buffer.from('no picture at all'), 'image/png');
    expect(await pictures()).toEqual({ xlsx: false, pdf: false });
  });
});

describe('RPT-14 who sees which report', () => {
  it('RPT-14 RPT-05 a report with its own permission is not in a manager’s list, and its address and files are refused', async () => {
    const keys = async (client: ApiClient) =>
      (await read<ReportListItem[]>(await client.get('/reports'))).map((each) => each.key);
    const own = ['gross-margin', 'station-profit'];
    expect(await keys(owner)).toEqual(expect.arrayContaining(own));
    const seen = await keys(manager);
    for (const key of own) {
      expect(seen).not.toContain(key);
      const query = `stationId=${world.stationId}&from=${day}&to=${day}`;
      for (const path of [
        `${key}?${query}`,
        `${key}?from=${day}&to=${day}`,
        `${key}/export?${query}&format=xlsx`,
        `${key}/export?${query}&format=pdf`,
      ]) {
        const response = await manager.get(`/reports/${path}`);
        expect(response.status, path).toBe(403);
        expect(await response.text()).toContain('for owners and accountants only');
      }
    }
    // Every report left in the list opens.
    for (const key of seen)
      expect(
        (await manager.get(`/reports/${key}?stationId=${world.stationId}&from=${day}&to=${day}`))
          .status,
        key,
      ).toBe(200);
  });

  it('RPT-14 the Reports list offers the payment mix to owners and managers, not to storekeepers', async () => {
    for (const client of [owner, manager]) {
      const list = await read<ReportListItem[]>(await client.get('/reports'));
      expect(list).toContainEqual(
        expect.objectContaining({ key: 'payment-mix', group: 'Sales and cash', kind: 'cash' }),
      );
    }
    await rows(
      `INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
       VALUES ($1, $2, 'storekeeper', $3, now() - interval '30 days')`,
      [world.tenantId, world.attendant.membershipId, world.stationId],
    );
    const storekeeper = await signIn(baseUrl, world.attendant.email, world.tenantId);
    const list = await read<ReportListItem[]>(await storekeeper.get('/reports'));
    expect(list.map((each) => each.key)).not.toContain('payment-mix');
    expect(
      (await mix(storekeeper, `stationId=${world.stationId}&from=${day}&to=${day}`)).status,
    ).toBe(403);
  });

  it("RPT-14 a station manager sees their own station only, never another's", async () => {
    const mine = await read<ReportDocument>(await mix(manager, `from=${day}&to=${day}`));
    expect(mine.rows.map((row) => row.station)).toEqual(['Main']);
    expect(
      (await mix(manager, `stationId=${world.otherStationId}&from=${day}&to=${day}`)).status,
    ).toBe(403);
  });

  it('RPT-14 a period too long, a day after today or no such report is refused', async () => {
    expect((await mix(owner, `from=2026-01-01&to=2026-12-31`)).status).toBe(400);
    expect((await mix(owner, `from=${day}&to=2999-01-01`)).status).toBe(400);
    expect((await mix(owner, `from=${day}&to=2026-01-01`)).status).toBe(400);
    expect((await owner.get(`/reports/no-such-report?from=${day}&to=${day}`)).status).toBe(404);
  });
});

describe('RPT-12 exporting a report', () => {
  const exported = (client: ApiClient, query: string) =>
    client.get(`/reports/payment-mix/export?${query}`);

  it('RPT-12 the owner exports Excel and PDF, for one station or every station', async () => {
    const xlsx = await exported(
      owner,
      `stationId=${world.stationId}&from=${day}&to=${day}&format=xlsx`,
    );
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers.get('content-type')).toContain('spreadsheetml');
    expect(xlsx.headers.get('content-disposition')).toBe(
      `attachment; filename="payment-mix-main-${day}.xlsx"`,
    );
    expect(
      Buffer.from(await xlsx.arrayBuffer())
        .subarray(0, 2)
        .toString(),
    ).toBe('PK');
    const pdf = await exported(owner, `from=${day}&to=${day}&format=pdf`);
    expect(pdf.status).toBe(200);
    expect(
      Buffer.from(await pdf.arrayBuffer())
        .subarray(0, 5)
        .toString(),
    ).toBe('%PDF-');
  });

  it('RPT-12 a manager exports their own station, not every station together', async () => {
    expect(
      (await exported(manager, `stationId=${world.stationId}&from=${day}&to=${day}&format=pdf`))
        .status,
    ).toBe(200);
    const all = await exported(manager, `from=${day}&to=${day}&format=xlsx`);
    expect(all.status).toBe(403);
    expect(await all.text()).toContain('Choose a station');
    expect((await exported(owner, `from=${day}&to=${day}&format=csv`)).status).toBe(400);
  });
});
