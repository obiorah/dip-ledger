// RPT-01, RPT-14 (web redesign part A, README section 10): the day's overview for Home and Shifts.
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type {
  Overview,
  OverviewTrend,
  OverviewShiftDetail,
  ShiftApproval,
  ShiftDay,
} from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { tradingDayOf, uuidv7, weekBefore } from '@dip-ledger/domain';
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
let managerWeb: ApiClient;
let attendant: ApiClient;
let nozzleA: string;
let nozzleB: string;
let pms: string;
let tankId: string;

const MINUTE = 60_000;
const start = testNow() - 60 * MINUTE;
/** Minutes every record of the running test moves by, to keep them in one trading day (see minutesIntoOneDay). */
let moved = 0;
const at = (minutes: number) => new Date(start + (minutes + moved) * MINUTE);

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
});
afterAll(() => app?.close());

beforeEach(async () => {
  moved = 0;
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  managerWeb = await signIn(baseUrl, world.manager.email, world.tenantId);
  attendant = await deviceClient(baseUrl, world, world.attendant);
  const { products } = await read<{ products: { id: string; presetKey: string }[] }>(
    await owner.get('/products'),
  );
  pms = products.find((product) => product.presetKey === 'PMS')!.id;
  tankId = await made(`/stations/${world.stationId}/tanks`, {
    name: 'Tank 1',
    productId: pms,
    capacityMilli: '33000000',
  });
  await made(`/stations/${world.stationId}/pumps`, {
    name: 'Pump 1',
    nozzles: [
      { name: 'A', tankId, startingMeter: '1000.50' },
      { name: 'B', tankId, startingMeter: '2000' },
    ],
  });
  const station = await read<{ pumps: { nozzles: { id: string; name: string }[] }[] }>(
    await owner.get(`/stations/${world.stationId}`),
  );
  nozzleA = station.pumps[0]!.nozzles.find((nozzle) => nozzle.name === 'A')!.id;
  nozzleB = station.pumps[0]!.nozzles.find((nozzle) => nozzle.name === 'B')!.id;
  await rows(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
     VALUES ($1, $2, 95000, $3, $4)`,
    [world.tenantId, pms, new Date(start - 3 * 86_400_000), world.owner.userId],
  );
});

const read = async <T>(response: Response) => (await response.json()) as T;
async function made(path: string, body: object) {
  const response = await owner.post(path, body);
  if (response.status !== 201) throw new Error(`${response.status} ${await response.text()}`);
  return (await read<{ id: string }>(response)).id;
}
const rows = <T extends object>(text: string, values: unknown[] = [world.tenantId]) =>
  withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);

/** Uploads one record as if the attendant made it on the station's device at that minute. */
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
  const body = await read<{ results: { status: string; code?: string }[] }>(response);
  expect(body.results[0]).toMatchObject({ status: 'applied' });
  return id;
}
const open = (minute: number, mode: string, meters: [string, string]) =>
  put('shifts', minute, {
    attendant_id: world.attendant.userId,
    mode,
    nozzles: JSON.stringify([
      { nozzle_id: nozzleA, opening_meter: meters[0], previous_meter: meters[0] },
      { nozzle_id: nozzleB, opening_meter: meters[1], previous_meter: meters[1] },
    ]),
  });
/** 10 litres at ₦950. */
const sale = (minute: number, shiftId: string, method: string) =>
  put('fuel_sales', minute, {
    shift_id: shiftId,
    nozzle_id: nozzleA,
    entered_as: 'litres',
    quantity_milli: '10000',
    unit_price_kobo: '95000',
    amount_kobo: '950000',
    method,
  });
const dayOf = async (shiftId: string) =>
  (
    await rows<{ day: string }>('SELECT trading_day::text AS day FROM shifts WHERE id = $1', [
      shiftId,
    ])
  )[0]!.day;
const panel = (client: ApiClient, shiftId: string) => client.get(`/overview/shifts/${shiftId}`);
const overview = (client: ApiClient, tradingDay?: string) =>
  client.get(`/overview${tradingDay ? `?tradingDay=${tradingDay}` : ''}`);

describe('RPT-01 the day across the stations', () => {
  it('RPT-01 SHF-15 the totals equal the shift reports; an open shift adds what it has rung up so far', async () => {
    // Minutes 0 to 24 in one trading day, whatever the hour: run between 06:36 and 07:00 Lagos they would cross 06:00.
    moved = minutesIntoOneDay(start, 0, 24);
    // Closed and waiting: 100 l on A and 20.5 on B at ₦950 = ₦114,475, ₦9,500 by card and ₦9,500 by
    // transfer, counted ₦5,000 short.
    const first = await open(0, 'per_transaction', ['1000.50', '2000']);
    await sale(1, first, 'card');
    await sale(2, first, 'transfer');
    await put('shift_closings', 20, {
      shift_id: first,
      nozzles: JSON.stringify([
        { nozzle_id: nozzleA, closing_meter: '1100.50' },
        { nozzle_id: nozzleB, closing_meter: '2020.50' },
      ]),
      declared_cash_kobo: '9047500',
      expected_cash_kobo: '9547500',
    });
    // Open: one cash sale of ₦9,500 stands; a card sale was voided.
    const second = await open(21, 'per_transaction', ['1100.50', '2020.50']);
    await sale(22, second, 'cash');
    const wrong = await sale(23, second, 'card');
    await put('fuel_sale_voids', 24, { sale_id: wrong, reason: 'wrong_amount' });

    const tradingDay = await dayOf(first);
    const report = await read<ShiftDay>(
      await owner.get(`/shifts/reports?stationId=${world.stationId}&tradingDay=${tradingDay}`),
    );
    const response = await overview(owner, tradingDay);
    expect(response.status).toBe(200);
    const day = await read<Overview>(response);

    // The closed figures, straight from the report.
    const nozzles = report.shifts.flatMap((shift) => shift.nozzles);
    const reportSales = nozzles.reduce((sum, nozzle) => sum + BigInt(nozzle.valueKobo), 0n);
    const reportLitres = nozzles.reduce((sum, nozzle) => sum + BigInt(nozzle.soldMilli), 0n);
    const counts = report.shifts.map((shift) => shift.declarations.at(-1)!);
    const reportDifference = counts.reduce((sum, count) => sum + BigInt(count.varianceKobo), 0n);
    expect(reportSales).toBe(11_447_500n);
    expect(reportDifference).toBe(-500_000n);

    const totals = {
      salesKobo: (reportSales + 950_000n).toString(),
      fuels: [
        {
          productId: pms,
          presetKey: 'PMS',
          unit: 'litre',
          soldMilli: (reportLitres + 10_000n).toString(),
          valueKobo: (reportSales + 950_000n).toString(),
        },
      ],
      cashDifferenceKobo: reportDifference.toString(),
      countedShifts: 1,
      waitingShifts: 1,
      openShifts: 1,
      reportAtClose: 0,
      paid: {
        cardKobo: counts[0]!.cardKobo,
        transferKobo: counts[0]!.transferKobo,
        // ₦123,975 sold, less ₦9,500 card and ₦9,500 transfer.
        cashKobo: '10497500',
      },
    };
    expect(day).toMatchObject({
      tradingDay,
      totals,
      stations: [
        { stationId: world.stationId, name: 'Main', lateSync: false, totals },
        {
          stationId: world.otherStationId,
          name: 'Other',
          lastSyncedAt: null,
          lateSync: false,
          totals: { salesKobo: '0', cashDifferenceKobo: '0', openShifts: 0, fuels: [] },
        },
      ],
      shifts: [
        {
          shiftId: first,
          stationName: 'Main',
          attendantName: world.attendant.name,
          pumps: ['Pump 1'],
          openedAt: at(0).toISOString(),
          closedAt: at(20).toISOString(),
          status: 'pending_approval',
          salesKobo: reportSales.toString(),
          varianceKobo: '-500000',
        },
        {
          shiftId: second,
          attendantName: world.attendant.name,
          closedAt: null,
          status: 'open',
          salesKobo: '950000',
          varianceKobo: null,
        },
      ],
    });
    expect(day.stations[0]!.lastSyncedAt).not.toBeNull();
  });

  it('RPT-01 an open shift recorded as totals is in no sales figure and reports at close; not counted is null, never 0', async () => {
    const shiftId = await open(0, 'totals', ['1000.50', '2000']);
    const day = await read<Overview>(await overview(owner, await dayOf(shiftId)));
    expect(day.totals).toMatchObject({
      salesKobo: '0',
      openShifts: 1,
      reportAtClose: 1,
      countedShifts: 0,
    });
    expect(day.shifts).toEqual([
      expect.objectContaining({ shiftId, mode: 'totals', salesKobo: null, varianceKobo: null }),
    ]);
  });

  it('RPT-01 BR-SHF-09 a card difference above ₦500 is on the station and the shift, as Shift reports has it', async () => {
    // ₦9,500 by card; nothing alerts before a terminal total is entered.
    const shiftId = await open(0, 'per_transaction', ['1000.50', '2000']);
    await sale(1, shiftId, 'card');
    await put('shift_closings', 20, {
      shift_id: shiftId,
      nozzles: JSON.stringify([
        { nozzle_id: nozzleA, closing_meter: '1010.50' },
        { nozzle_id: nozzleB, closing_meter: '2000' },
      ]),
      declared_cash_kobo: '0',
      expected_cash_kobo: '0',
    });
    const tradingDay = await dayOf(shiftId);
    const before = await read<Overview>(await overview(owner, tradingDay));
    expect(before.stations[0]!.cardAlertKobo).toBeNull();
    expect(before.shifts[0]!.cardAlertKobo).toBeNull();
    const enter = async (totalKobo: string, forShift: string | null, reason?: string) =>
      expect(
        (
          await managerWeb.post('/shifts/terminal-totals', {
            stationId: world.stationId,
            shiftId: forShift,
            tradingDay,
            label: 'POS 1',
            totalKobo,
            reason,
          })
        ).status,
      ).toBe(200);
    // The day's POS 1 says ₦8,900: ₦600 below the card sales, an alert on the station. The shift has no
    // total of its own, so the day's checks it.
    await enter('890000', null);
    const report = async () =>
      read<ShiftDay>(
        await owner.get(`/shifts/reports?stationId=${world.stationId}&tradingDay=${tradingDay}`),
      );
    let day = await read<Overview>(await overview(owner, tradingDay));
    expect(day.stations[0]!.cardAlertKobo).toBe('-60000');
    expect(day.stations[0]!.cardAlertKobo).toBe((await report()).card.differenceKobo);
    // Both sides of the same check: terminal ₦8,900, recorded card sales ₦9,500.
    expect(day.stations[0]!.cardAmounts).toEqual({
      terminalKobo: '890000',
      recordedKobo: '950000',
    });
    expect(day.shifts[0]!.cardAlertKobo).toBeNull();
    expect(day.shifts[0]!.cardAmounts).toBeNull();
    // The shift's own POS 1 total says ₦10,100: ₦600 above its card sales, an alert on the shift.
    await enter('1010000', shiftId);
    day = await read<Overview>(await overview(owner, tradingDay));
    expect(day.shifts[0]!.cardAlertKobo).toBe('60000');
    expect(day.shifts[0]!.cardAlertKobo).toBe((await report()).shifts[0]!.card.differenceKobo);
    expect(day.shifts[0]!.cardAmounts).toEqual({ terminalKobo: '1010000', recordedKobo: '950000' });
    expect(day.stations[0]!.cardAlertKobo).toBe('-60000');
    // ₦500 below is no alert.
    await enter('900000', null, 'A slip was missed');
    day = await read<Overview>(await overview(owner, tradingDay));
    expect(day.stations[0]!.cardAlertKobo).toBeNull();
    expect(day.stations[0]!.cardAmounts).toBeNull();
    expect(day.shifts[0]!.cardAlertKobo).toBe('60000');
  });

  it('RPT-01 today lists a shift still open from an earlier day and one reopened there, with their day; their sales stay in that day', async () => {
    // Two more pumps, so each shift holds nozzles of its own.
    await made(`/stations/${world.stationId}/pumps`, {
      name: 'Pump 2',
      nozzles: [{ name: 'A', tankId, startingMeter: '500' }],
    });
    await made(`/stations/${world.stationId}/pumps`, {
      name: 'Pump 3',
      nozzles: [{ name: 'A', tankId, startingMeter: '300' }],
    });
    const station = await read<{ pumps: { name: string; nozzles: { id: string }[] }[] }>(
      await owner.get(`/stations/${world.stationId}`),
    );
    const nozzleOf = (pump: string) => station.pumps.find((p) => p.name === pump)!.nozzles[0]!.id;
    const [two, three] = [nozzleOf('Pump 2'), nozzleOf('Pump 3')];
    const openOn = (minute: number, nozzle: string, meter: string) =>
      put('shifts', minute, {
        attendant_id: world.attendant.userId,
        mode: 'per_transaction',
        nozzles: JSON.stringify([
          { nozzle_id: nozzle, opening_meter: meter, previous_meter: meter },
        ]),
      });
    const close = (minute: number, shiftId: string, nozzles: [string, string][], cash: string) =>
      put('shift_closings', minute, {
        shift_id: shiftId,
        nozzles: JSON.stringify(
          nozzles.map(([nozzle_id, closing_meter]) => ({ nozzle_id, closing_meter })),
        ),
        declared_cash_kobo: cash,
        expected_cash_kobo: cash,
      });
    const cashSale = (minute: number, shiftId: string, nozzle: string) =>
      put('fuel_sales', minute, {
        shift_id: shiftId,
        nozzle_id: nozzle,
        entered_as: 'litres',
        quantity_milli: '10000',
        unit_price_kobo: '95000',
        amount_kobo: '950000',
        method: 'cash',
      });

    // More than a day ago: Pump 1 sold 10 L for ₦9,500, closed with no difference, then reopened.
    const reopened = await open(-1700, 'per_transaction', ['1000.50', '2000']);
    await close(
      -1650,
      reopened,
      [
        [nozzleA, '1010.50'],
        [nozzleB, '2000'],
      ],
      '950000',
    );
    expect(
      (await owner.post(`/shifts/${reopened}/reopen`, { reason: 'Meter A misread' })).status,
    ).toBe(204);
    // Opened on Pump 2 then and still open, with ₦9,500 rung up.
    const carried = await openOn(-1500, two, '500');
    await cashSale(-1490, carried, two);
    // Today: Pump 3 sold 20 L for ₦19,000 and closed with no difference.
    const todays = await openOn(55, three, '300');
    await close(58, todays, [[three, '320']], '1900000');

    const today = tradingDayOf(new Date(), '06:00');
    const earlier = await dayOf(carried);
    expect(await dayOf(reopened)).not.toBe(today);
    expect(earlier).not.toBe(today);
    expect(await dayOf(todays)).toBe(today);

    const reportOf = async (tradingDay: string) =>
      read<ShiftDay>(
        await owner.get(`/shifts/reports?stationId=${world.stationId}&tradingDay=${tradingDay}`),
      );
    const salesOf = (report: ShiftDay) =>
      report.shifts
        .flatMap((shift) => shift.nozzles)
        .reduce((sum, nozzle) => sum + BigInt(nozzle.valueKobo), 0n);

    const day = await read<Overview>(await overview(owner));
    expect(day.tradingDay).toBe(today);
    expect(day.shifts).toEqual([
      expect.objectContaining({
        shiftId: reopened,
        tradingDay: await dayOf(reopened),
        status: 'reopened',
        pumps: ['Pump 1'],
        salesKobo: '950000',
      }),
      expect.objectContaining({
        shiftId: carried,
        tradingDay: earlier,
        status: 'open',
        pumps: ['Pump 2'],
        salesKobo: '950000',
      }),
      expect.objectContaining({ shiftId: todays, tradingDay: today, status: 'closed' }),
    ]);
    // Only today's shift is in today's figures, which equal today's shift report; the one carried open is
    // open now, the reopened one is not.
    const todayReport = await reportOf(today);
    expect(salesOf(todayReport)).toBe(1_900_000n);
    expect(day.totals).toMatchObject({
      salesKobo: salesOf(todayReport).toString(),
      fuels: [{ productId: pms, soldMilli: '20000', valueKobo: '1900000' }],
      cashDifferenceKobo: '0',
      countedShifts: 1,
      waitingShifts: 0,
      openShifts: 1,
      reportAtClose: 0,
      paid: { cashKobo: '1900000', cardKobo: '0', transferKobo: '0' },
    });
    expect(day.stations[0]!.totals).toEqual(day.totals);

    // Their own day still has them, by its report.
    const back = await read<Overview>(await overview(owner, earlier));
    expect(back.shifts.map((shift) => shift.shiftId)).toContain(carried);
    if ((await dayOf(reopened)) === earlier) {
      expect(back.totals.salesKobo).toBe((salesOf(await reportOf(earlier)) + 950_000n).toString());
    }
  });

  it("RPT-01 without a day it is today's trading day, by the business's day start", async () => {
    const day = await read<Overview>(await overview(owner));
    expect(day.tradingDay).toBe(tradingDayOf(new Date(), '06:00'));
    expect((await overview(owner, 'yesterday')).status).toBe(400);
  });

  it('RPT-01 marks a station whose devices last synced more than six hours ago; a revoked device does not count', async () => {
    await rows(
      `UPDATE devices SET last_synced_at = now() - interval '7 hours' WHERE tenant_id = $1`,
    );
    let day = await read<Overview>(await overview(owner));
    expect(day.stations[0]).toMatchObject({ stationId: world.stationId, lateSync: true });
    await rows(
      `INSERT INTO devices (tenant_id, station_id, name, secret_hash, last_synced_at, revoked_at)
       VALUES ($1, $2, 'Old tablet', 'x', now(), now())`,
      [world.tenantId, world.stationId],
    );
    day = await read<Overview>(await overview(owner));
    expect(day.stations[0]).toMatchObject({ lateSync: true });
    expect(day.today).toBe(true);
    expect(day.figures.alerts).toContainEqual({ kind: 'sync', count: 1 });
    // A day of the past is complete once the station synced after its end less six hours.
    const past = await read<Overview>(await overview(owner, weekBefore(day.tradingDay)));
    expect(past.today).toBe(false);
    expect(past.stations[0]).toMatchObject({ stationId: world.stationId, lateSync: false });
  });

  it('RPT-01 today is compared with the same weekday last week up to the same time, unless a shift is recorded as totals', async () => {
    moved = minutesIntoOneDay(start, 0, 24);
    const first = await open(0, 'per_transaction', ['1000.50', '2000']);
    await sale(1, first, 'cash');
    await sale(2, first, 'card');
    const day = await dayOf(first);
    const lastWeek = async () => {
      // The day asked for is the one that runs now, except in the minutes moved across 06:00.
      const response = await owner.get(
        `/overview/trend${day === tradingDayOf(new Date(), '06:00') ? '' : `?tradingDay=${day}`}`,
      );
      expect(response.status).toBe(200);
      return (await read<OverviewTrend>(response)).lastWeek;
    };
    // Nothing to compare with.
    expect(await lastWeek()).toBeNull();
    // A week before: one sale at the same minute, and one long after this time of day.
    const [copied] = await rows<{ id: string }>(
      `INSERT INTO shifts (id, tenant_id, station_id, attendant_id, mode, status, opened_at, trading_day, created_by)
       SELECT gen_random_uuid(), tenant_id, station_id, attendant_id, mode, 'closed', opened_at - interval '7 days',
              trading_day - 7, created_by FROM shifts WHERE tenant_id = $1 AND id = $2 RETURNING id`,
      [world.tenantId, first],
    );
    await rows(
      `INSERT INTO shift_nozzles (tenant_id, station_id, shift_id, nozzle_id, tank_id, product_id, opening_meter,
                                  previous_meter, released_at)
       SELECT tenant_id, station_id, $3, nozzle_id, tank_id, product_id, opening_meter, previous_meter, now()
       FROM shift_nozzles WHERE tenant_id = $1 AND shift_id = $2`,
      [world.tenantId, first, copied!.id],
    );
    await rows(
      `INSERT INTO fuel_sales (id, tenant_id, station_id, shift_id, nozzle_id, product_id, entered_as, quantity_milli,
                               unit_price_kobo, amount_kobo, method, sold_at, trading_day, created_by)
       SELECT gen_random_uuid(), tenant_id, station_id, $3, nozzle_id, product_id, entered_as, quantity_milli,
              unit_price_kobo, amount_kobo, method,
              CASE WHEN method = 'cash' THEN sold_at - interval '7 days' ELSE now() - interval '6 days 23 hours' END,
              trading_day - 7, created_by
       FROM fuel_sales WHERE tenant_id = $1 AND shift_id = $2`,
      [world.tenantId, first, copied!.id],
    );
    if (day === tradingDayOf(new Date(), '06:00')) {
      // Two sales now against the one of a week ago at this time: 100.0% more.
      expect(await lastWeek()).toMatchObject({
        tradingDay: weekBefore(day),
        changeTenths: '1000',
        upTo: expect.any(String) as string,
      });
      await rows(`UPDATE shifts SET mode = 'totals' WHERE tenant_id = $1 AND id = $2`, [
        world.tenantId,
        copied!.id,
      ]);
      expect(await lastWeek()).toBeNull();
    }
  });
});

describe('RPT-14 whose stations', () => {
  it('RPT-14 a manager of one station gets nothing of another; an accountant sees every station', async () => {
    const shiftId = await open(0, 'per_transaction', ['1000.50', '2000']);
    await sale(1, shiftId, 'cash');
    const tradingDay = await dayOf(shiftId);

    let day = await read<Overview>(await overview(managerWeb, tradingDay));
    expect(day.stations.map((station) => station.stationId)).toEqual([world.stationId]);
    expect(day.shifts.map((shift) => shift.shiftId)).toEqual([shiftId]);

    // The same manager, now of the other station only.
    await rows('UPDATE role_assignments SET station_id = $1 WHERE id = $2', [
      world.otherStationId,
      world.manager.assignmentIds[0],
    ]);
    const response = await overview(managerWeb, tradingDay);
    expect(response.status).toBe(200);
    const text = await response.text();
    day = JSON.parse(text) as Overview;
    expect(day.stations.map((station) => station.stationId)).toEqual([world.otherStationId]);
    expect(day.shifts).toEqual([]);
    expect(day.totals).toMatchObject({ salesKobo: '0', openShifts: 0 });
    for (const secret of [shiftId, world.stationId, 'Main', 'Pump 1']) {
      expect(text).not.toContain(secret);
    }

    await rows(`UPDATE role_assignments SET role = 'accountant', station_id = NULL WHERE id = $1`, [
      world.manager.assignmentIds[0],
    ]);
    day = await read<Overview>(await overview(managerWeb, tradingDay));
    expect(day.stations.map((station) => station.name)).toEqual(['Main', 'Other']);
    expect(day.totals.salesKobo).toBe('950000');
  });

  it('RPT-14 a storekeeper, whose reports are of stock, gets no totals and no cash figures', async () => {
    await open(0, 'per_transaction', ['1000.50', '2000']);
    await rows(`UPDATE role_assignments SET role = 'storekeeper' WHERE id = $1`, [
      world.manager.assignmentIds[0],
    ]);
    const response = await overview(managerWeb);
    expect(response.status).toBe(403);
    const text = await response.text();
    expect(text).toContain('PERMISSION_DENIED');
    expect(text).not.toMatch(/Kobo|Main/);
  });

  it('RPT-01 an attendant, who reads no reports, is refused', async () => {
    const response = await attendant.get('/overview');
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('PERMISSION_DENIED');
  });
});

describe('RPT-01 the shift panel', () => {
  it('RPT-01 an open shift brings its meters at opening, what it has rung up so far at the price in force, and a meter that opened at another reading', async () => {
    const shiftId = await put('shifts', 0, {
      attendant_id: world.attendant.userId,
      mode: 'per_transaction',
      nozzles: JSON.stringify([
        {
          nozzle_id: nozzleA,
          opening_meter: '1005',
          previous_meter: '1000.50',
          reason: 'pump_repaired',
          note: 'New pulser',
        },
        { nozzle_id: nozzleB, opening_meter: '2000', previous_meter: '2000' },
      ]),
    });
    await sale(1, shiftId, 'cash');
    await sale(2, shiftId, 'card');
    const voided = await sale(3, shiftId, 'transfer');
    await put('fuel_sale_voids', 4, { sale_id: voided, reason: 'wrong_amount' });

    const response = await panel(managerWeb, shiftId);
    expect(response.status).toBe(200);
    const detail = await read<OverviewShiftDetail>(response);
    expect(detail).toEqual({
      shift: expect.objectContaining({
        shiftId,
        stationName: 'Main',
        attendantName: world.attendant.name,
        pumps: ['Pump 1'],
        status: 'open',
        closedAt: null,
        salesKobo: '1900000',
        varianceKobo: null,
        tradingDay: await dayOf(shiftId),
      }),
      report: null,
      open: {
        nozzles: [
          {
            nozzleId: nozzleA,
            label: 'Pump 1 A',
            productName: expect.any(String),
            unit: 'litre',
            openingMeter: '1005.00',
            soldMilli: '20000',
            valueKobo: '1900000',
            priceKobo: '95000',
          },
          expect.objectContaining({
            nozzleId: nozzleB,
            label: 'Pump 1 B',
            openingMeter: '2000.00',
            soldMilli: '0',
            valueKobo: '0',
          }),
        ],
        salesKobo: '1900000',
        cardKobo: '950000',
        transferKobo: '0',
        cashExpectedKobo: '950000',
      },
      mismatches: [
        {
          nozzleId: nozzleA,
          label: 'Pump 1 A',
          previousMeter: '1000.50',
          openingMeter: '1005.00',
          reason: 'pump_repaired',
          note: 'New pulser',
        },
      ],
    });
  });

  it('RPT-01 SHF-13 a counted shift brings its own shift report, the same as Shift reports shows it', async () => {
    const shiftId = await open(0, 'per_transaction', ['1000.50', '2000']);
    await sale(1, shiftId, 'card');
    await put('shift_closings', 20, {
      shift_id: shiftId,
      nozzles: JSON.stringify([
        { nozzle_id: nozzleA, closing_meter: '1100.50' },
        { nozzle_id: nozzleB, closing_meter: '2000' },
      ]),
      declared_cash_kobo: '8000000',
      expected_cash_kobo: '8550000',
    });
    const tradingDay = await dayOf(shiftId);
    const day = await read<ShiftDay>(
      await owner.get(`/shifts/reports?stationId=${world.stationId}&tradingDay=${tradingDay}`),
    );
    const detail = await read<OverviewShiftDetail>(await panel(owner, shiftId));
    expect(detail.report).toEqual(day.shifts[0]);
    expect(detail.open).toBeNull();
    expect(detail.mismatches).toEqual([]);
    expect(detail.shift).toMatchObject({
      shiftId,
      status: 'pending_approval',
      salesKobo: '9500000',
      varianceKobo: '-550000',
      tradingDay,
    });

    // The approvals list names the pumps, the day and who must decide (README section 7).
    const approvals = await read<ShiftApproval[]>(await managerWeb.get('/shifts/approvals'));
    expect(approvals).toEqual([
      expect.objectContaining({ shiftId, pumps: ['Pump 1'], tradingDay, band: 'manager' }),
    ]);
  });

  it("RPT-14 another station's shift, a storekeeper and a shift that does not exist are all no such shift", async () => {
    const shiftId = await open(0, 'per_transaction', ['1000.50', '2000']);
    await rows('UPDATE role_assignments SET station_id = $1 WHERE id = $2', [
      world.otherStationId,
      world.manager.assignmentIds[0],
    ]);
    let response = await panel(managerWeb, shiftId);
    expect(response.status).toBe(404);
    let text = await response.text();
    for (const secret of ['Main', 'Pump 1', 'Kobo']) expect(text).not.toContain(secret);

    await rows(`UPDATE role_assignments SET role = 'storekeeper', station_id = $1 WHERE id = $2`, [
      world.stationId,
      world.manager.assignmentIds[0],
    ]);
    response = await panel(managerWeb, shiftId);
    expect(response.status).toBe(404);
    text = await response.text();
    expect(text).not.toMatch(/Kobo|Main/);

    expect((await panel(owner, randomUUID())).status).toBe(404);
    expect((await panel(owner, 'not-a-shift')).status).toBe(400);
    expect((await attendant.get(`/overview/shifts/${shiftId}`)).status).toBe(403);
  });
});
