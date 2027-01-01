// RPT-07, RPT-12, RPT-14, NFR-15 (P1.7 PR 1): the Reports list and the frame every report shares, proved with
// the payment mix. It reads the day as Home does, so the two agree to the kobo.
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Overview, ReportDocument, ReportListItem } from '@dip-ledger/contracts';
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

describe('RPT-14 who sees which report', () => {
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
