// POS-12: an attendant sells shop items marked "forecourt" in their own open shift, on a till of the
// shift; its cash is counted with the shift's (BR-SHF-06) and the till closes with it.
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '@dip-ledger/db';
import type { ShiftDay } from '@dip-ledger/contracts';
import {
  cash,
  deviceClient,
  line,
  openTill,
  put,
  read,
  rows,
  sale,
  tillWorld,
} from './till-world.js';

// The attendant is only a pump attendant here: no mart_cashier role.
const shared = tillWorld({ martCashier: false });
let { baseUrl, world, owner, water, bread } = shared;
let nozzle: string;
beforeEach(async () => {
  ({ baseUrl, world, owner, water, bread } = shared);
  const { products } = await read<{ products: { id: string; presetKey: string }[] }>(
    await owner.get('/products'),
  );
  const pms = products.find((product) => product.presetKey === 'PMS')!.id;
  const tank = await owner.post(`/stations/${world.stationId}/tanks`, {
    name: 'Tank 1',
    productId: pms,
    capacityMilli: '33000000',
  });
  const tankId = (await read<{ id: string }>(tank)).id;
  await owner.post(`/stations/${world.stationId}/pumps`, {
    name: 'Pump 1',
    nozzles: [{ name: 'A', tankId, startingMeter: '1000' }],
  });
  const station = await read<{ pumps: { nozzles: { id: string }[] }[] }>(
    await owner.get(`/stations/${world.stationId}`),
  );
  nozzle = station.pumps[0]!.nozzles[0]!.id;
  await rows(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
     VALUES ($1, $2, 95000, now() - interval '3 days', $3)`,
    [world.tenantId, pms, world.owner.userId],
  );
  // The water is sold at the pumps; the bread is not.
  expect((await owner.patch(`/catalogue/${water}`, { forecourt: true })).status).toBe(204);
});

/** The attendant's shift, totals mode, on nozzle A. */
async function openShift(minute = 0) {
  const shift = await put('shifts', minute, {
    attendant_id: world.attendant.userId,
    mode: 'totals',
    nozzles: JSON.stringify([{ nozzle_id: nozzle, opening_meter: '1000', previous_meter: '1000' }]),
  });
  expect(shift).toMatchObject({ status: 'applied' });
  return shift.id;
}
const forecourtTill = (shiftId: string, minute = 1, more: object = {}) =>
  put('till_sessions', minute, {
    cashier_id: world.attendant.userId,
    opening_float_kobo: '0',
    shift_id: shiftId,
    ...more,
  });
/** One bottle of water, ₦1,075, in cash. */
const oneWater = (tillId: string, seq: number, waters = line(water, '1000', '107500')) =>
  sale(tillId, seq, [waters], [cash('107500')], '107500');
/** 10 litres at ₦950 by the meter, all in cash: ₦9,500 of fuel. */
const closing = (shiftId: string, declared: string) => ({
  shift_id: shiftId,
  nozzles: JSON.stringify([{ nozzle_id: nozzle, closing_meter: '1010' }]),
  card_kobo: '0',
  transfer_kobo: '0',
  declared_cash_kobo: declared,
  expected_cash_kobo: declared,
});

describe('the forecourt till', () => {
  it('POS-12 an attendant opens a till of their own open shift, with no float', async () => {
    const shiftId = await openShift();
    expect(await forecourtTill(shiftId, 1, { opening_float_kobo: '500000' })).toMatchObject({
      status: 'rejected',
      code: 'INVALID_RECORD',
    });
    const till = await forecourtTill(shiftId);
    expect(till).toMatchObject({ status: 'applied' });
    expect(
      await rows('SELECT shift_id, opening_float_kobo, status FROM till_sessions WHERE id = $1', [
        till.id,
      ]),
    ).toEqual([{ shift_id: shiftId, opening_float_kobo: '0', status: 'open' }]);
    // One a shift.
    expect(await forecourtTill(shiftId, 2)).toMatchObject({
      status: 'rejected',
      code: 'TILL_ALREADY_OPEN',
    });
    // Without a shift the attendant has no mart till: the roles give them no till.open.
    expect(
      await put('till_sessions', 5, {
        cashier_id: world.attendant.userId,
        opening_float_kobo: '0',
      }),
    ).toMatchObject({ status: 'rejected', code: 'PERMISSION_DENIED' });
  });

  it('POS-12 only items marked forecourt are sold there, and the stock goes down', async () => {
    const shiftId = await openShift();
    const till = await forecourtTill(shiftId);
    const sold = await put('mart_sales', 2, oneWater(till.id, 1));
    expect(sold).toMatchObject({ status: 'applied' });
    expect(
      await rows<{ quantity_milli: string }>(
        'SELECT quantity_milli FROM stock_ledger WHERE product_id = $1',
        [water],
      ),
    ).toEqual([{ quantity_milli: '-1000' }]);
    const notHere = await put(
      'mart_sales',
      3,
      sale(till.id, 2, [line(bread, '1000', '120000')], [cash('120000')], '120000'),
    );
    expect(notHere).toMatchObject({ status: 'rejected', code: 'NOT_FORECOURT' });
  });

  it('POS-12 another attendant’s shift gets no till, and a closed shift none', async () => {
    const shiftId = await openShift();
    const managerDevice = await deviceClient(baseUrl, world, world.manager);
    // The manager may open it for the attendant of a shift here, not for themselves.
    expect(
      await put(
        'till_sessions',
        1,
        { cashier_id: world.manager.userId, opening_float_kobo: '0', shift_id: shiftId },
        world.manager,
        managerDevice,
      ),
    ).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });
    expect(await put('shift_closings', 5, closing(shiftId, '950000'))).toMatchObject({
      status: 'applied',
    });
    expect(await forecourtTill(shiftId, 6)).toMatchObject({
      status: 'rejected',
      code: 'SHIFT_CLOSED',
    });
  });

  it('POS-12 BR-SHF-06 the shift expects its forecourt cash on its own line, voids left out, and the till closes with it', async () => {
    const shiftId = await openShift();
    const till = await forecourtTill(shiftId);
    const waters = line(water, '1000', '107500');
    const kept = await put('mart_sales', 2, oneWater(till.id, 1, waters));
    expect(kept).toMatchObject({ status: 'applied' });
    const voided = await put('mart_sales', 3, oneWater(till.id, 2));
    // An attendant's void needs a manager, as a cashier's does (POS-09).
    const managerDevice = await deviceClient(baseUrl, world, world.manager);
    expect(
      await put('mart_sale_voids', 4, {
        till_session_id: till.id,
        sale_id: voided.id,
        reason: 'mistake',
        note: null,
        approved_by: world.manager.userId,
      }),
    ).toMatchObject({ status: 'applied' });
    // Goods come back at the mart till, whose cash pays the refund; not here, even for a manager.
    expect(
      await put(
        'mart_returns',
        5,
        {
          till_session_id: till.id,
          sale_id: kept.id,
          reason: 'faulty',
          note: null,
          refund_method: 'cash',
          refund_kobo: '107500',
          approved_by: world.manager.userId,
          lines: JSON.stringify([
            {
              id: randomUUID(),
              sale_line_id: waters.id,
              quantity_milli: '1000',
              condition: 'saleable',
            },
          ]),
        },
        world.manager,
        managerDevice,
      ),
    ).toMatchObject({ status: 'rejected', code: 'FORECOURT_TILL' });

    // ₦9,500 of fuel + ₦1,075 of water = ₦10,575.
    const closed = await put('shift_closings', 10, closing(shiftId, '1057500'));
    expect(closed).toMatchObject({ status: 'applied' });
    expect(
      await rows(
        `SELECT expected_sales_kobo, mart_cash_kobo, expected_cash_kobo, variance_kobo, band
           FROM shift_declarations WHERE shift_id = $1`,
        [shiftId],
      ),
    ).toEqual([
      {
        expected_sales_kobo: '950000',
        mart_cash_kobo: '107500',
        expected_cash_kobo: '1057500',
        variance_kobo: '0',
        band: 'automatic',
      },
    ]);
    expect(await rows('SELECT status FROM till_sessions WHERE id = $1', [till.id])).toEqual([
      { status: 'closed' },
    ]);
    // Counted, the till takes no more sales.
    expect(await put('mart_sales', 11, oneWater(till.id, 3))).toMatchObject({
      status: 'rejected',
      code: 'TILL_CLOSED',
    });
  });

  it('POS-12 POS-11 a forecourt till is not closed on its own', async () => {
    const shiftId = await openShift();
    const till = await forecourtTill(shiftId);
    const count = {
      till_session_id: till.id,
      attempt: 1,
      declared_cash_kobo: '0',
      cash_count: null,
    };
    // The attendant may not count a till at all; a manager may, but not this one: it closes with its shift.
    expect(await put('till_closings', 2, count)).toMatchObject({
      status: 'rejected',
      code: 'PERMISSION_DENIED',
    });
    const managerDevice = await deviceClient(baseUrl, world, world.manager);
    expect(await put('till_closings', 3, count, world.manager, managerDevice)).toMatchObject({
      status: 'rejected',
      code: 'FORECOURT_TILL',
    });
  });
});

/** One bottle of water, ₦1,075, by card. */
const cardWater = (tillId: string, seq: number) =>
  sale(
    tillId,
    seq,
    [line(water, '1000', '107500')],
    [
      {
        id: randomUUID(),
        method: 'card',
        amount_kobo: '107500',
        tendered_kobo: null,
        reference: 'T1',
      },
    ],
    '107500',
  );
const dayOf = async (shiftId: string) =>
  (
    await rows<{ day: string }>('SELECT trading_day::text AS day FROM shifts WHERE id = $1', [
      shiftId,
    ])
  )[0]!.day;
const report = async (shiftId: string) =>
  read<ShiftDay>(
    await owner.get(
      `/shifts/reports?stationId=${world.stationId}&tradingDay=${await dayOf(shiftId)}`,
    ),
  );
/** The manager enters a card terminal's total for the shift, or for the whole day. */
const terminal = async (shiftId: string, forShift: boolean, kobo: string) => {
  const managerDevice = await deviceClient(baseUrl, world, world.manager);
  const entered = await put(
    'terminal_totals',
    20,
    {
      ...(forShift ? { shift_id: shiftId } : {}),
      trading_day: await dayOf(shiftId),
      label: 'POS 1',
      total_kobo: kobo,
    },
    world.manager,
    managerDevice,
  );
  expect(entered).toMatchObject({ status: 'applied' });
};
/** ₦5,000 of fuel on card, the rest of the ₦9,500 in cash. */
const fuelOnCard = (shiftId: string) => ({
  ...closing(shiftId, '450000'),
  card_kobo: '500000',
});

describe('POS-12 SHF-13 shop card sales in the terminal comparison', () => {
  it('POS-12 SHF-13 the shift compares fuel and shop card sales with its terminal', async () => {
    const shiftId = await openShift();
    const till = await forecourtTill(shiftId);
    expect(await put('mart_sales', 2, cardWater(till.id, 1))).toMatchObject({ status: 'applied' });
    expect(await put('shift_closings', 10, fuelOnCard(shiftId))).toMatchObject({
      status: 'applied',
    });
    await terminal(shiftId, true, '607500');
    // ₦5,000 of fuel + ₦1,075 of water = ₦6,075 on the slip: nothing too much.
    expect(await report(shiftId)).toMatchObject({
      shifts: [
        {
          card: { cardSalesKobo: '607500', differenceKobo: '0', basis: 'shift' },
          shop: { cashKobo: '0', cardKobo: '107500', transferKobo: '0' },
        },
      ],
    });
  });

  it('POS-12 SHF-13 the day compares every shift’s shop card sales with its terminal; a voided one is left out', async () => {
    const shiftId = await openShift();
    const till = await forecourtTill(shiftId);
    expect(await put('mart_sales', 2, cardWater(till.id, 1))).toMatchObject({ status: 'applied' });
    const voided = await put('mart_sales', 3, cardWater(till.id, 2));
    await deviceClient(baseUrl, world, world.manager);
    expect(
      await put('mart_sale_voids', 4, {
        till_session_id: till.id,
        sale_id: voided.id,
        reason: 'mistake',
        note: null,
        approved_by: world.manager.userId,
      }),
    ).toMatchObject({ status: 'applied' });
    expect(await put('shift_closings', 10, fuelOnCard(shiftId))).toMatchObject({
      status: 'applied',
    });
    await terminal(shiftId, false, '607500');
    expect(await report(shiftId)).toMatchObject({
      card: { cardSalesKobo: '607500', differenceKobo: '0', basis: 'day' },
      shifts: [{ shop: { cardKobo: '107500' } }],
    });
  });

  it('POS-12 SHF-13 a shift with no shop sales compares as before, to the kobo', async () => {
    const shiftId = await openShift();
    expect(await put('shift_closings', 10, fuelOnCard(shiftId))).toMatchObject({
      status: 'applied',
    });
    await terminal(shiftId, true, '600000');
    expect(await report(shiftId)).toMatchObject({
      shifts: [
        {
          card: { cardSalesKobo: '500000', differenceKobo: '100000', basis: 'shift' },
          shop: { cashKobo: '0', cardKobo: '0', transferKobo: '0' },
        },
      ],
    });
  });
});

/** Ends this person's role at the station now: what they made earlier was made with it. */
const revoke = (role: string) =>
  rows(`UPDATE role_assignments SET revoked_at = now() WHERE membership_id = $1 AND role = $2`, [
    world.attendant.membershipId,
    role,
  ]);
const voidOf = (tillId: string, saleId: string) => ({
  till_session_id: tillId,
  sale_id: saleId,
  reason: 'mistake',
  note: null,
  approved_by: world.manager.userId,
});

describe('DEV-09 the permission of a till record, then and now', () => {
  it('DEV-09 POS-12 a forecourt till’s records need the fuel sale permission, then and now', async () => {
    const shiftId = await openShift();
    const till = await forecourtTill(shiftId);
    const sold = await put('mart_sales', 2, oneWater(till.id, 1));
    expect(sold).toMatchObject({ status: 'applied' });
    await deviceClient(baseUrl, world, world.manager);
    // Made while a pump attendant, uploaded after the role ended: held for a manager, not refused.
    await revoke('pump_attendant');
    expect(await put('mart_sales', 3, oneWater(till.id, 2))).toMatchObject({
      status: 'held',
      code: 'CREATOR_CHANGED',
    });
    expect(await put('mart_sale_voids', 4, voidOf(till.id, sold.id))).toMatchObject({
      status: 'held',
      code: 'CREATOR_CHANGED',
    });
  });

  it('DEV-09 POS-12 a forecourt till opened after the role ended is held, not refused for want of a mart role', async () => {
    const shiftId = await openShift();
    await revoke('pump_attendant');
    expect(await forecourtTill(shiftId)).toMatchObject({ status: 'held', code: 'CREATOR_CHANGED' });
  });

  it('DEV-09 POS-01 a mart till’s records need the mart permissions, then and now, whatever the forecourt', async () => {
    await rows(
      `INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
       VALUES ($1, $2, 'mart_cashier', $3, now() - interval '30 days')`,
      [world.tenantId, world.attendant.membershipId, world.stationId],
    );
    const tillId = await openTill(0);
    const sold = await put(
      'mart_sales',
      1,
      sale(tillId, 1, [line(bread, '1000', '120000')], [cash('120000')], '120000'),
    );
    expect(sold).toMatchObject({ status: 'applied' });
    const shiftId = await openShift(2);
    await deviceClient(baseUrl, world, world.manager);
    // The mart role ends; the attendant is still a pump attendant, which opens no mart till.
    await revoke('mart_cashier');
    const held = { status: 'held', code: 'CREATOR_CHANGED' };
    expect(
      await put(
        'mart_sales',
        3,
        sale(tillId, 2, [line(bread, '1000', '120000')], [cash('120000')], '120000'),
      ),
    ).toMatchObject(held);
    expect(await put('mart_sale_voids', 4, voidOf(tillId, sold.id))).toMatchObject(held);
    expect(
      await put('till_sessions', 5, {
        cashier_id: world.attendant.userId,
        opening_float_kobo: '0',
      }),
    ).toMatchObject(held);
    // The shift's forecourt till needs only the fuel sale permission, which they still hold.
    expect(await forecourtTill(shiftId, 6)).toMatchObject({ status: 'applied' });
  });
});

describe('POS-12 a record made before the count, uploaded after it', () => {
  it('POS-12 a sale and a void made before the shift’s count are applied and flagged; the count stays; after the count, refused', async () => {
    const shiftId = await openShift();
    const till = await forecourtTill(shiftId);
    const early = await put('mart_sales', 2, oneWater(till.id, 1));
    expect(early).toMatchObject({ status: 'applied' });
    // The shift is counted at minute 10: ₦9,500 of fuel and the ₦1,075 the server knew of.
    expect(await put('shift_closings', 10, closing(shiftId, '1057500'))).toMatchObject({
      status: 'applied',
    });
    // Made at minute 5 and 6, they arrive now.
    const late = await put('mart_sales', 5, oneWater(till.id, 2));
    expect(late).toMatchObject({ status: 'applied', code: 'MADE_BEFORE_COUNT' });
    expect(late.reason).toContain(`receipt ${shared.stationCode}-${shared.deviceCode}-2`);
    expect(late.reason).toContain('₦1,075.00 in cash');
    await deviceClient(baseUrl, world, world.manager);
    const voided = await put('mart_sale_voids', 6, voidOf(till.id, early.id));
    expect(voided).toMatchObject({ status: 'applied', code: 'MADE_BEFORE_COUNT' });
    expect(
      await rows<{ quantity_milli: string }>(
        'SELECT quantity_milli FROM stock_ledger WHERE product_id = $1 ORDER BY created_at, id',
        [water],
      ),
    ).toHaveLength(3);
    // The count is as it was.
    expect(
      await rows(
        'SELECT mart_cash_kobo, expected_cash_kobo FROM shift_declarations WHERE shift_id = $1',
        [shiftId],
      ),
    ).toEqual([{ mart_cash_kobo: '107500', expected_cash_kobo: '1057500' }]);
    const attention = await read<{ recordId: string; code: string }[]>(
      await owner.get('/sync/attention'),
    );
    expect(
      attention
        .filter((each) => each.code === 'MADE_BEFORE_COUNT')
        .map((each) => each.recordId)
        .sort(),
    ).toEqual([late.id, voided.id].sort());
    // Made after the count: refused, as before.
    expect(await put('mart_sales', 11, oneWater(till.id, 3))).toMatchObject({
      status: 'rejected',
      code: 'TILL_CLOSED',
    });
    // SHF-17: the shift's correction counts the late sale and the void: ₦1,075 of water, not ₦1,075 twice.
    expect(
      (await owner.post(`/shifts/${shiftId}/reopen`, { reason: 'Late shop sales' })).status,
    ).toBe(204);
    expect(
      (
        await owner.post(`/shifts/${shiftId}/corrections`, {
          nozzles: [{ nozzleId: nozzle, openingMeter: '1000', closingMeter: '1010' }],
          cardKobo: '0',
          transferKobo: '0',
          declaredCashKobo: '1057500',
        })
      ).status,
    ).toBe(204);
    expect(
      (
        await rows<{ mart_cash_kobo: string; variance_kobo: string }>(
          'SELECT mart_cash_kobo, variance_kobo FROM shift_declarations WHERE shift_id = $1 ORDER BY received_at, attempt',
          [shiftId],
        )
      ).at(-1),
    ).toEqual({ mart_cash_kobo: '107500', variance_kobo: '0' });
  });

  it('POS-12 a forecourt till opened before the count but uploaded after it is kept, closed, with its sale', async () => {
    const shiftId = await openShift();
    // The shift is counted at minute 10, with no shop sales; the phone was offline.
    expect(await put('shift_closings', 10, closing(shiftId, '950000'))).toMatchObject({
      status: 'applied',
    });
    // Opened after the count: refused, as before.
    expect(await forecourtTill(shiftId, 11)).toMatchObject({
      status: 'rejected',
      code: 'SHIFT_CLOSED',
    });
    // Opened at minute 4 and sold from at minute 5, they arrive now.
    const till = await forecourtTill(shiftId, 4);
    expect(till).toMatchObject({ status: 'applied' });
    expect(till.code).toBeUndefined();
    expect(await rows('SELECT status FROM till_sessions WHERE id = $1', [till.id])).toEqual([
      { status: 'closed' },
    ]);
    const late = await put('mart_sales', 5, oneWater(till.id, 1));
    expect(late).toMatchObject({ status: 'applied', code: 'MADE_BEFORE_COUNT' });
    expect(
      await rows('SELECT quantity_milli FROM stock_ledger WHERE product_id = $1', [water]),
    ).toEqual([{ quantity_milli: '-1000' }]);
    // The count is as it was.
    expect(
      await rows(
        'SELECT mart_cash_kobo, expected_cash_kobo FROM shift_declarations WHERE shift_id = $1',
        [shiftId],
      ),
    ).toEqual([{ mart_cash_kobo: '0', expected_cash_kobo: '950000' }]);
    // A sale made after the count on that till: refused.
    expect(await put('mart_sales', 12, oneWater(till.id, 2))).toMatchObject({
      status: 'rejected',
      code: 'TILL_CLOSED',
    });
    // SHF-17: the shift's correction counts the late sale.
    expect(
      (await owner.post(`/shifts/${shiftId}/reopen`, { reason: 'A late shop sale' })).status,
    ).toBe(204);
    expect(
      (
        await owner.post(`/shifts/${shiftId}/corrections`, {
          nozzles: [{ nozzleId: nozzle, openingMeter: '1000', closingMeter: '1010' }],
          cardKobo: '0',
          transferKobo: '0',
          declaredCashKobo: '1057500',
        })
      ).status,
    ).toBe(204);
    expect(
      (
        await rows<{ mart_cash_kobo: string; variance_kobo: string }>(
          'SELECT mart_cash_kobo, variance_kobo FROM shift_declarations WHERE shift_id = $1 ORDER BY received_at, attempt',
          [shiftId],
        )
      ).at(-1),
    ).toEqual({ mart_cash_kobo: '107500', variance_kobo: '0' });
  });
});

describe('POS-12 one forecourt till per shift and device', () => {
  it('POS-12 a second phone in the same shift opens its own till; one phone opens one', async () => {
    const shiftId = await openShift();
    expect(await forecourtTill(shiftId)).toMatchObject({ status: 'applied' });
    const deviceId = randomUUID();
    const secret = `secret-${randomUUID()}`;
    await rows(
      'INSERT INTO devices (id, tenant_id, station_id, name, secret_hash) VALUES ($1, $2, $3, $4, $5)',
      [deviceId, world.tenantId, world.stationId, 'Phone 2', sha256(secret)],
    );
    const second = await deviceClient(
      baseUrl,
      {
        ...world,
        device: { id: deviceId, secret, credential: `${world.tenantId}.${deviceId}.${secret}` },
      },
      world.attendant,
    );
    const data = { cashier_id: world.attendant.userId, opening_float_kobo: '0', shift_id: shiftId };
    expect(await put('till_sessions', 2, data, world.attendant, second)).toMatchObject({
      status: 'applied',
    });
    expect(await put('till_sessions', 3, data, world.attendant, second)).toMatchObject({
      status: 'rejected',
      code: 'TILL_ALREADY_OPEN',
    });
    expect(
      await rows('SELECT count(*)::int AS tills FROM till_sessions WHERE shift_id = $1', [shiftId]),
    ).toEqual([{ tills: 2 }]);
  });
});
