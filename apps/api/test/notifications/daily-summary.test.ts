// NOT-04 (P1.7): the daily owner summary: when it goes out, to whom, once, and with the dashboard's own figures.
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { NotificationInbox, Overview, SummaryTime } from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import {
  dayBefore,
  formatNaira,
  summaryRunOn,
  tradingDayBounds,
  tradingDayOf,
  uuidv7,
} from '@dip-ledger/domain';
import { MailService } from '../../src/mail/mail.service.js';
import { DeliveryService } from '../../src/notifications/delivery.service.js';
import { JobQueue } from '../../src/notifications/job-queue.js';
import { JobsModule } from '../../src/worker.module.js';
import { testNow } from '../support/clock.js';
import {
  bootApp,
  createWorld,
  deviceClient,
  signIn,
  type ApiClient,
  type World,
} from '../support/world.js';
import { seedMonth, type SeededMonth } from '../reports/seeded-month.js';

const HOUR = 60 * 60_000;

let app: INestApplication;
let worker: TestingModule;
let second: TestingModule;
let baseUrl: string;
let adminUrl: string;
let world: World;
let owner: ApiClient;

const read = async <T>(response: Response) => {
  expect(response.status).toBe(200);
  return (await response.json()) as T;
};
const rows = <T extends object>(text: string, values: unknown[]) =>
  withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);
const workerOf = async () => {
  const module = await Test.createTestingModule({ imports: [JobsModule] }).compile();
  return module.init();
};
const run = (tenantId: string, at: Date, by = worker) =>
  by.get(DeliveryService).tanks(tenantId, at);
const mailed = (to: string) =>
  [worker, second]
    .flatMap((each) => each.get(MailService).sent)
    .filter((mail) => mail.to === to && mail.subject.startsWith('Daily summary'));
const summaries = async (client: ApiClient) =>
  (await read<NotificationInbox>(await client.get('/notifications'))).items.filter(
    (item) => item.type === 'daily_summary',
  );
/** As if the time had been set long ago. */
const timeIs = (tenantId: string, time: string) =>
  rows(
    `UPDATE tenants SET summary_time = $2, summary_time_set_at = now() - interval '90 days' WHERE id = $1`,
    [tenantId, time],
  );
/** An open shift on a day, so the business trades. */
const openShift = (at: Date) =>
  rows(
    `INSERT INTO shifts (id, tenant_id, station_id, attendant_id, mode, status, opened_at, trading_day, created_by)
     VALUES ($1, $2, $3, $4, 'per_transaction', 'open', $5, $6, $4)`,
    [
      randomUUID(),
      world.tenantId,
      world.stationId,
      world.attendant.userId,
      at,
      tradingDayOf(at, '06:00'),
    ],
  );

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
  [worker, second] = await Promise.all([workerOf(), workerOf()]);
});
afterAll(async () => {
  await worker?.close();
  await second?.close();
  await app?.close();
});

beforeEach(async () => {
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
});

const evening = summaryRunOn('2026-12-20', '22:00', '06:00').at;

describe('NOT-04 the daily owner summary', () => {
  it('NOT-04 goes out at the time set, once to each owner, in two workers at once and after a restart', async () => {
    await timeIs(world.tenantId, '22:00');
    await openShift(new Date(evening.getTime() - 5 * HOUR));
    await run(world.tenantId, new Date(evening.getTime() - 60_000));
    expect(mailed(world.owner.email)).toEqual([]);

    await Promise.all([
      run(world.tenantId, evening),
      run(world.tenantId, evening, second),
      run(world.tenantId, new Date(evening.getTime() + 1000)),
    ]);
    await run(world.tenantId, new Date(evening.getTime() + 2 * HOUR), second);
    const sent = mailed(world.owner.email);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toBe('Daily summary, Sunday 20 December 2026');
    expect(sent[0]!.text).toContain('Sunday 20 December 2026, so far today (at 10:00 pm)');
    expect(sent[0]!.text).toMatch(/shift \(.*\) is still open\./);
    expect(sent[0]!.text).toContain('/?day=2026-12-20');
    // RPT-13: the shift of Main sold nothing yet; at Other nobody recorded anything, which is no ₦0.00.
    const [main, other] = sent[0]!.text.split('OTHER');
    expect(main).toContain('Fuel sales: ₦0.00');
    for (const line of ['Fuel sales', 'Shop sales', 'Expenses'])
      expect(other).toContain(`${line}: Not recorded`);
    expect(other).not.toContain('₦0.00');
    expect(mailed(world.manager.email)).toEqual([]);

    const [item, ...others] = await summaries(owner);
    expect(others).toEqual([]);
    expect(item).toMatchObject({
      tradingDay: '2026-12-20',
      // NOT-05: what a push message says has no amount.
      title: 'Daily summary, Sunday 20 December 2026',
      body: 'The figures of your stations so far today are ready.',
    });
    expect(`${item!.title} ${item!.body}`).not.toMatch(/₦|\d,\d/);
    // The worker comes back at the next time at the latest.
    const next = worker.get(JobQueue).captured.filter((job) => job.name === 'tanks');
    expect(next.length).toBeGreaterThan(0);
    for (const job of next) expect(job.delayMs!).toBeLessThanOrEqual(24 * HOUR);

    await run(world.tenantId, new Date(evening.getTime() + 24 * HOUR));
    expect(mailed(world.owner.email)).toHaveLength(2);
  });

  it('NOT-04 in the morning it covers the whole day that ended, and names a station that has not synced', async () => {
    await timeIs(world.tenantId, '06:30');
    await openShift(new Date(evening.getTime() - 5 * HOUR));
    await rows(`UPDATE devices SET last_synced_at = $2 WHERE tenant_id = $1`, [
      world.tenantId,
      new Date(evening.getTime() - 4 * HOUR),
    ]);
    await run(world.tenantId, summaryRunOn('2026-12-21', '06:30', '06:00').at);
    const [mail] = mailed(world.owner.email);
    expect(mail!.subject).toBe('Daily summary, Sunday 20 December 2026');
    expect(mail!.text).toContain('Sunday 20 December 2026, the whole day');
    expect(mail!.text).toContain('has not synced since 20 Dec, 6:00 pm');
  });

  it('NOT-04 an owner who turned it off gets none at all', async () => {
    await timeIs(world.tenantId, '22:00');
    await openShift(new Date(evening.getTime() - 5 * HOUR));
    for (const channel of ['in_app', 'push', 'email']) {
      const response = await owner.request('PUT', '/notifications/preferences', {
        type: 'daily_summary',
        channel,
        enabled: false,
      });
      expect(response.status).toBeLessThan(300);
    }
    await run(world.tenantId, evening);
    expect(mailed(world.owner.email)).toEqual([]);
    expect(await summaries(owner)).toEqual([]);
  });

  it('NOT-04 a business that has not traded for a week gets none', async () => {
    await timeIs(world.tenantId, '22:00');
    await openShift(new Date(evening.getTime() - 9 * 24 * HOUR));
    await run(world.tenantId, evening);
    expect(mailed(world.owner.email)).toEqual([]);
  });

  it('NOT-04 an owner sets the time; it works the same day if it has not passed, and is audited', async () => {
    const before = await read<SummaryTime>(await owner.get('/settings/daily-summary'));
    expect(before).toMatchObject({ time: '22:00', tradingDayStart: '06:00' });
    const set = (time: string) => owner.request('PUT', '/settings/daily-summary', { time });
    const lagos = (ms: number) => new Date(Date.now() + ms + HOUR).toISOString().slice(11, 16);

    // Ten minutes from now can be 22:00 itself, and a time that does not change is not audited.
    await timeIs(world.tenantId, lagos(12 * HOUR));
    const soon = await read<SummaryTime>(await set(lagos(10 * 60_000)));
    expect(Date.parse(soon.next.at) - Date.now()).toBeLessThan(11 * 60_000);
    const passed = await read<SummaryTime>(await set(lagos(-10 * 60_000)));
    expect(Date.parse(passed.next.at) - Date.now()).toBeGreaterThan(23 * HOUR);
    // Passed when it was set: nothing goes out now.
    await openShift(new Date());
    await run(world.tenantId, new Date());
    expect(mailed(world.owner.email)).toEqual([]);

    expect((await set('25:00')).status).toBe(400);
    const manager = await signIn(baseUrl, world.manager.email, world.tenantId);
    expect((await manager.get('/settings/daily-summary')).status).toBe(403);
    const audited = await rows<{ n: string }>(
      `SELECT count(*) AS n FROM audit_log WHERE tenant_id = $1 AND action = 'settings.daily_summary'`,
      [world.tenantId],
    );
    expect(Number(audited[0]!.n)).toBe(2);
  });
});

describe('NOT-04 what the email says', () => {
  it('NOT-04 gives litres by product, stock loss or gain and open alerts, for all stations and for each', async () => {
    const made = async (path: string, body: object) => {
      const response = await owner.post(path, body);
      expect(response.status).toBe(201);
      return ((await response.json()) as { id: string }).id;
    };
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
      nozzles: [{ name: 'A', tankId, startingMeter: '1000' }],
    });
    // 1 mm is 10 L.
    const chart = await owner.request('PUT', `/tanks/${tankId}/calibration`, {
      rows: [
        { dipMm: 0, volumeMilli: '0' },
        { dipMm: 3300, volumeMilli: '33000000' },
      ],
    });
    expect(chart.status).toBe(204);
    const station = await read<{ pumps: { nozzles: { id: string }[] }[] }>(
      await owner.get(`/stations/${world.stationId}`),
    );
    const nozzleId = station.pumps[0]!.nozzles[0]!.id;
    // Yesterday: a whole trading day in the past, whatever the hour.
    const day = dayBefore(tradingDayOf(new Date(testNow()), '06:00'));
    const { from } = tradingDayBounds(day, '06:00');
    await rows(
      `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
       VALUES ($1, $2, 95000, $3, $4)`,
      [world.tenantId, pms, new Date(from.getTime() - 24 * HOUR), world.owner.userId],
    );
    const manager = await deviceClient(baseUrl, world, world.manager);
    const put = async (table: string, hour: number, data: object) => {
      const madeAt = new Date(from.getTime() + hour * HOUR);
      const id = uuidv7(madeAt.getTime(), randomBytes(10));
      const { results } = await read<{ results: { status: string }[] }>(
        await manager.post('/sync/upload', {
          entries: [
            {
              opId: randomBytes(8).toString('hex'),
              op: 'PUT',
              table,
              id,
              data,
              createdAt: madeAt.toISOString(),
              createdBy: world.manager.userId,
            },
          ],
        }),
      );
      expect(results[0], table).toMatchObject({ status: 'applied' });
      return id;
    };
    // 10,000 L, 100 L sold at ₦950, then a dip of 9,850 L: 50 L lost, beyond the 0.5% of PMS.
    await put('dips', 1, { tank_id: tankId, purpose: 'opening', dip_mm: 1000 });
    const shiftId = await put('shifts', 2, {
      attendant_id: world.manager.userId,
      mode: 'per_transaction',
      nozzles: JSON.stringify([
        { nozzle_id: nozzleId, opening_meter: '1000', previous_meter: '1000' },
      ]),
    });
    await put('shift_closings', 10, {
      shift_id: shiftId,
      nozzles: JSON.stringify([{ nozzle_id: nozzleId, closing_meter: '1100' }]),
      declared_cash_kobo: '9500000',
      expected_cash_kobo: '9500000',
    });
    await put('dips', 12, { tank_id: tankId, purpose: 'closing', dip_mm: 985 });
    const next = new Date(Date.parse(`${day}T00:00:00Z`) + 24 * HOUR).toISOString().slice(0, 10);
    const due = summaryRunOn(next, '06:30', '06:00').at;
    await rows('UPDATE devices SET last_synced_at = $2 WHERE tenant_id = $1', [
      world.tenantId,
      due,
    ]);
    await timeIs(world.tenantId, '06:30');
    await run(world.tenantId, due);

    const blocks = mailed(world.owner.email)[0]!.text.split('\n\n');
    const block = (title: string) => blocks.find((each) => each.startsWith(`${title}\n`))!;
    const sold = [
      expect.stringMatching(/^PMS.*: 100\.0 L$/),
      'Fuel sales: ₦95,000.00',
      'Shop sales: Not recorded',
      'Cash difference: No difference',
      'Card difference: No total entered',
      'Stock loss or gain: −50.0 L',
      'Expenses: Not recorded',
      'Open alerts: 1 tank beyond its limit',
    ];
    expect(block('ALL STATIONS').split('\n').slice(1)).toEqual(sold);
    expect(block('MAIN').split('\n').slice(1)).toEqual(sold);
    expect(block('OTHER').split('\n').slice(1)).toEqual([
      'Fuel sales: Not recorded',
      'Shop sales: Not recorded',
      'Cash difference: Not counted yet',
      'Card difference: No total entered',
      'Stock loss or gain: No dips yet',
      'Expenses: Not recorded',
      'Open alerts: None',
    ]);
  });
});

describe('NOT-04 RPT-13 the email and the dashboard agree', () => {
  it('NOT-04 RPT-13 a day of the seeded month has the same figures in the email, on Home and in the book', async () => {
    const month: SeededMonth = await seedMonth(baseUrl, adminUrl);
    await month.arriveLate();
    const book = month.book.at(-3)!;
    await timeIs(month.world.tenantId, '06:30');
    const date = new Date(Date.parse(`${book.tradingDay}T00:00:00Z`) + 24 * HOUR)
      .toISOString()
      .slice(0, 10);
    await run(month.world.tenantId, summaryRunOn(date, '06:30', '06:00').at);
    const text = mailed(month.world.owner.email)[0]!.text;
    const home = await read<Overview>(
      await month.owner.get(`/overview?tradingDay=${book.tradingDay}`),
    );
    const fuels = Object.values(book.fuels).reduce((sum, fuel) => sum + fuel.valueKobo, 0n);
    expect(home.totals.salesKobo).toBe(fuels.toString());
    expect(text).toContain(`Fuel sales: ₦${formatNaira(fuels)}`);
    expect(text).toContain(`Shop sales: ₦${formatNaira(BigInt(home.figures.shopKobo!))}`);
    const difference = book.shiftDifferenceKobo + book.tillDifferenceKobo;
    expect(home.figures.cashDifferenceKobo).toBe(difference.toString());
    expect(text).toContain(
      `Cash difference: ${difference === 0n ? 'No difference' : difference < 0n ? `Short ₦${formatNaira(-difference)}` : `Over ₦${formatNaira(difference)}`}`,
    );
    const spent = home.figures.expenses.approvedKobo;
    expect(BigInt(spent ?? 0)).toBe(book.expenses.approved);
    expect(text).toContain(
      `Expenses: ${spent ? `₦${formatNaira(BigInt(spent))}` : 'Not recorded'}`,
    );
  }, 90_000);
});
