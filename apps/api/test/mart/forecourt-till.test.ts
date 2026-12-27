// POS-12: an attendant sells shop items marked "forecourt" in their own open shift, on a till of the
// shift; its cash is counted with the shift's (BR-SHF-06) and the till closes with it.
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { cash, deviceClient, line, put, read, rows, sale, tillWorld } from './till-world.js';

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
