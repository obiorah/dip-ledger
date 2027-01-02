// PRD-GAPS No. 112 (ADR 0038), BR-SHF-09, RPT-09: the card terminals of a shop till, and one it shares with the pumps.
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type {
  Overview,
  ReportDocument,
  ShiftDay,
  SyncToken,
  TillDetail,
} from '@dip-ledger/contracts';
import {
  deviceClient,
  line,
  openTill,
  put,
  read,
  rows,
  sale,
  tillWorld,
  type ApiClient,
} from './till-world.js';
import { signIn } from '../support/world.js';

const shared = tillWorld();
let { baseUrl, world, owner, cashier, bread } = shared;
let manager: ApiClient;
let managerDevice: ApiClient;
beforeEach(async () => {
  ({ baseUrl, world, owner, cashier, bread } = shared);
  manager = await signIn(baseUrl, world.manager.email, world.tenantId);
  managerDevice = await deviceClient(baseUrl, world, world.manager);
});

/** A loaf at ₦1,200, by card. */
const cardSale = (tillId: string, seq: number, minute = seq) =>
  put(
    'mart_sales',
    minute,
    sale(
      tillId,
      seq,
      [line(bread, '1000', '120000')],
      [
        {
          id: randomUUID(),
          method: 'card',
          amount_kobo: '120000',
          tendered_kobo: null,
          reference: null,
        },
      ],
      '120000',
    ),
  );
const totals = (...of: [label: string, kobo: string][]) =>
  JSON.stringify(of.map(([label, total_kobo]) => ({ label, total_kobo })));
const count = (
  tillId: string,
  terminals?: string | null,
  attempt = 1,
  minute = 30,
  cash = '500000',
) =>
  put('till_closings', minute, {
    till_session_id: tillId,
    attempt,
    declared_cash_kobo: cash,
    ...(terminals === undefined ? {} : { terminals }),
  });
const detail = async (tillId: string, as = manager) =>
  read<TillDetail>(await as.get(`/mart/tills/${tillId}`));
const dayOf = async (tillId: string) =>
  (
    await rows<{ day: string }>(
      'SELECT trading_day::text AS day FROM till_sessions WHERE id = $1',
      [tillId],
    )
  )[0]!.day;
const enter = (as: ApiClient, tillId: string, label: string, totalKobo: string, reason?: string) =>
  as.post(`/mart/tills/${tillId}/terminals`, { label, totalKobo, reason });
const overview = async (day: string) =>
  read<Overview>(await owner.get(`/overview?tradingDay=${day}`));
const cardReport = async (day: string) =>
  (await read<ReportDocument>(await owner.get(`/reports/card-check?from=${day}&to=${day}`))).rows;

describe('the card terminals of a shop till', () => {
  it('RPT-09 BR-SHF-09 the cashier’s totals check the till’s card sales, on the till, the card report and the alerts', async () => {
    const tillId = await openTill(0, '500000');
    for (const seq of [1, 2])
      expect(await cardSale(tillId, seq)).toMatchObject({ status: 'applied' });
    // ₦2,400 by card; the terminal says ₦3,100, so ₦700 more: above the ₦500 of an alert.
    expect(await count(tillId, totals(['POS 3', '310000']))).toMatchObject({ status: 'applied' });
    const day = await dayOf(tillId);
    expect((await detail(tillId)).card).toMatchObject({
      terminals: [{ label: 'POS 3', totalKobo: '310000', changes: [] }],
      cardSalesKobo: '240000',
      differenceKobo: '70000',
      alert: true,
      basis: 'shift',
      mayEnter: true,
      mayReplace: true,
    });
    const home = await overview(day);
    expect(home.tillAlerts).toMatchObject([
      {
        tillId,
        cardAlertKobo: '70000',
        cardAmounts: { terminalKobo: '310000', recordedKobo: '240000' },
      },
    ]);
    expect(home.figures).toMatchObject({ cardDifferenceKobo: '70000' });
    expect(home.figures.alerts).toContainEqual({ kind: 'card', count: 1 });
    expect(home.stations[0]!.cardAlertKobo).toBeNull();
    expect(await cardReport(day)).toContainEqual(
      expect.objectContaining({
        sales: '240000',
        unchecked: '0',
        checked: '240000',
        terminals: '310000',
        difference: '70000',
      }),
    );
  });

  it('RPT-09 an older phone’s close without totals is accepted and reads "not entered", never 0.00', async () => {
    const tillId = await openTill(0, '500000');
    await cardSale(tillId, 1);
    expect(await count(tillId)).toMatchObject({ status: 'applied' });
    expect((await detail(tillId)).card).toMatchObject({
      terminals: [],
      cardSalesKobo: '120000',
      differenceKobo: null,
      alert: false,
      basis: null,
    });
    const day = await dayOf(tillId);
    expect(await cardReport(day)).toContainEqual(
      expect.objectContaining({
        sales: '120000',
        unchecked: '120000',
        checked: null,
        terminals: null,
        difference: null,
      }),
    );
    // A day total of the forecourt's terminal says nothing of this till either.
    expect(
      (
        await manager.post('/shifts/terminal-totals', {
          stationId: world.stationId,
          shiftId: null,
          tradingDay: day,
          label: 'POS 1',
          totalKobo: '0',
        })
      ).status,
    ).toBe(200);
    expect((await detail(tillId)).card).toMatchObject({ differenceKobo: null, basis: null });
    // The manager enters it afterwards.
    expect((await enter(manager, tillId, 'POS 3', '120000')).status).toBe(204);
    expect((await detail(tillId)).card).toMatchObject({ differenceKobo: '0', basis: 'shift' });
  });

  it('RPT-09 a later total needs a reason, and after the trading day an owner; a recount never fails on it', async () => {
    const tillId = await openTill(0, '500000');
    await cardSale(tillId, 1);
    // ₦2,000 short: it waits, and the manager sends it back.
    const first = await count(tillId, totals(['POS 3', '100000']), 1, 30, '300000');
    expect(first).toMatchObject({ status: 'applied' });
    expect(
      await put(
        'till_decisions',
        31,
        { till_session_id: tillId, closing_id: first.id, decision: 'recount', comment: 'Again' },
        world.manager,
        managerDevice,
      ),
    ).toMatchObject({ status: 'applied' });
    expect(await count(tillId, totals(['pos 3', '110000'], ['POS 4', '0']), 2, 32)).toMatchObject({
      status: 'applied',
    });
    expect((await detail(tillId)).card).toMatchObject({
      terminals: [
        {
          label: 'pos 3',
          changes: [
            {
              beforeKobo: '100000',
              totalKobo: '110000',
              byName: world.attendant.name,
              reason: 'The till was counted again.',
            },
          ],
        },
        { label: 'POS 4', totalKobo: '0', changes: [] },
      ],
      differenceKobo: '-10000',
    });
    const refused = await enter(manager, tillId, 'POS 3', '120000');
    expect(refused.status).toBe(400);
    expect(await read(refused)).toMatchObject({ code: 'REASON_REQUIRED' });
    expect((await enter(manager, tillId, 'POS 3', '120000', 'Second slip')).status).toBe(204);
    expect((await detail(tillId)).card).toMatchObject({ differenceKobo: '0' });
    expect((await enter(cashier, tillId, 'POS 3', '1', 'Mine')).status).toBe(404);

    await rows(`UPDATE till_sessions SET trading_day = trading_day - 2 WHERE tenant_id = $1`);
    expect((await detail(tillId)).card).toMatchObject({ mayEnter: true, mayReplace: false });
    expect((await enter(manager, tillId, 'POS 3', '130000', 'Late')).status).toBe(403);
    expect((await enter(owner, tillId, 'POS 3', '130000', 'Late')).status).toBe(204);
    // A recount after the day: the count is taken, the terminal's total stays, and a manager is told.
    await rows(`UPDATE till_sessions SET status = 'pending_approval' WHERE tenant_id = $1`);
    await rows(
      `INSERT INTO till_decisions (id, tenant_id, station_id, till_session_id, closing_id, decision, comment, decided_by, decided_at)
       SELECT gen_random_uuid(), tenant_id, station_id, till_session_id, id, 'recount', 'Again', created_by, now()
         FROM till_closings WHERE tenant_id = $1 AND attempt = 2`,
    );
    const again = await count(tillId, totals(['POS 3', '90000']), 3, 61);
    expect(again).toMatchObject({ status: 'applied', code: 'TERMINAL_TOTAL_CHANGED' });
    expect((await detail(tillId)).counts).toHaveLength(3);
    expect((await detail(tillId)).card).toMatchObject({
      terminals: [{ totalKobo: '130000' }, { totalKobo: '0' }],
    });
  });

  it('RPT-09 BR-SHF-09 a terminal shared by pumps and shop is checked for the whole day, and no difference shows at both', async () => {
    const tillId = await openTill(0, '500000');
    await cardSale(tillId, 1);
    const day = await dayOf(tillId);
    // A shift with ₦9,500 by card, on the same terminal.
    const shiftId = await closedShift(day, '950000');
    await rows(
      `INSERT INTO terminal_totals (id, tenant_id, station_id, trading_day, shift_id, label, total_kobo, entered_at, created_by)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, 'POS 1', 950000, now() - interval '50 minutes', $5)`,
      [world.tenantId, world.stationId, day, shiftId, world.manager.userId],
    );
    // Its slip at the shop's close covers the day: ₦10,700, all of it.
    expect(await count(tillId, totals(['POS 1', '1070000']))).toMatchObject({ status: 'applied' });
    expect((await detail(tillId)).card).toMatchObject({
      cardSalesKobo: '120000',
      differenceKobo: null,
      basis: 'day',
    });
    const report = async () =>
      read<ShiftDay>(
        await owner.get(`/shifts/reports?stationId=${world.stationId}&tradingDay=${day}`),
      );
    expect(await report()).toMatchObject({
      withShop: true,
      card: {
        terminals: [{ label: 'POS 1', totalKobo: '1070000' }],
        cardSalesKobo: '1070000',
        differenceKobo: '0',
        basis: 'day',
      },
      shifts: [{ card: { differenceKobo: null, basis: 'day' } }],
    });
    // NFR-22: a shop till's total has no slip photo, so the report names none to look up.
    expect((await report()).card.terminals[0]).not.toHaveProperty('id');
    expect(await cardReport(day)).toContainEqual(
      expect.objectContaining({ sales: '1070000', checked: '1070000', difference: '0' }),
    );
    // ₦1,000 missing shows once: at the station, not at the shift or the till.
    expect((await enter(manager, tillId, 'POS 1', '970000', 'Misread')).status).toBe(204);
    const home = await overview(day);
    expect(home.stations[0]!.cardAlertKobo).toBe('-100000');
    expect(home.shifts[0]!.cardAlertKobo).toBeNull();
    expect(home.tillAlerts).toEqual([]);
    expect(home.figures).toMatchObject({ cardDifferenceKobo: '-100000' });
    expect(home.figures.alerts).toContainEqual({ kind: 'card', count: 1 });
  });

  it('RPT-09 DEV-09 the phone’s sync token has the closed shop tills with their terminals', async () => {
    const tillId = await openTill(0, '500000');
    await cardSale(tillId, 1);
    const shopTills = async () =>
      (await read<SyncToken>(await cashier.post('/sync/token', {}))).shopTills;
    expect(await shopTills()).toEqual([]);
    await count(tillId, totals(['POS 3', '120000']));
    expect(await shopTills()).toEqual([
      {
        tillId,
        tradingDay: await dayOf(tillId),
        cardKobo: '120000',
        terminals: [
          { label: 'POS 3', totalKobo: '120000', enteredAt: expect.any(String) as string },
        ],
      },
    ]);
  });
});

/** A forecourt shift of the day, closed, with its card sales as its report has them. */
async function closedShift(day: string, cardKobo: string) {
  const [id, closingId] = [randomUUID(), randomUUID()];
  await rows(
    `INSERT INTO shifts (id, tenant_id, station_id, attendant_id, attendant_role, mode, status, opened_at, trading_day, created_by, device_id)
     VALUES ($1, $2, $3, $4, 'attendant', 'totals', 'closed', now() - interval '2 hours', $5, $4, $6)`,
    [id, world.tenantId, world.stationId, world.attendant.userId, day, world.device.id],
  );
  await rows(
    `INSERT INTO shift_closings (id, tenant_id, station_id, shift_id, version, expected_sales_kobo, late_price_reading, closed_at, created_by, device_id)
     VALUES ($1, $2, $3, $4, 1, $7, false, now() - interval '55 minutes', $5, $6)`,
    [
      closingId,
      world.tenantId,
      world.stationId,
      id,
      world.attendant.userId,
      world.device.id,
      cardKobo,
    ],
  );
  await rows(
    `INSERT INTO shift_declarations (id, tenant_id, station_id, shift_id, closing_id, attempt, expected_sales_kobo, card_kobo,
       transfer_kobo, expected_cash_kobo, declared_cash_kobo, variance_kobo, band, declared_at, created_by, device_id)
     VALUES ($1, $2, $3, $4, $5, 1, $6, $6, 0, 0, 0, 0, 'automatic', now() - interval '55 minutes', $7, $8)`,
    [
      randomUUID(),
      world.tenantId,
      world.stationId,
      id,
      closingId,
      cardKobo,
      world.attendant.userId,
      world.device.id,
    ],
  );
  return id;
}
