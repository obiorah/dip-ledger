// SHF-07, SHF-09 to SHF-12, BR-SHF-06 to BR-SHF-08, BR-SHF-11: closing a shift, its cash and its variance.
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import {
  shiftDay,
  type ShiftApproval,
  type ShiftDay,
  type SyncAttentionItem,
} from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { uuidv7 } from '@dip-ledger/domain';
import {
  bootApp,
  createWorld,
  deviceClient,
  signIn,
  type ApiClient,
  type Person,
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
let manager: ApiClient;
let nozzleA: string;
let nozzleB: string;
let pms: string;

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
  manager = await deviceClient(baseUrl, world, world.manager);
  const { products } = await read<{ products: { id: string; presetKey: string }[] }>(
    await owner.get('/products'),
  );
  pms = products.find((product) => product.presetKey === 'PMS')!.id;
  const tankId = await made(`/stations/${world.stationId}/tanks`, {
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
  await price(95000, new Date(start - 86_400_000));
});

const read = async <T>(response: Response) => (await response.json()) as T;
async function made(path: string, body: object) {
  const response = await owner.post(path, body);
  if (response.status !== 201) throw new Error(`${response.status} ${await response.text()}`);
  return (await read<{ id: string }>(response)).id;
}
const rows = <T extends object>(text: string, values: unknown[] = [world.tenantId]) =>
  withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);
const price = (kobo: number, from: Date) =>
  rows(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [world.tenantId, pms, kobo, from, world.owner.userId],
  );

/** Uploads one record as if `person` made it on the station's device at that minute. */
async function put(
  table: string,
  minute: number,
  data: object,
  person: Person = world.attendant,
  from = attendant,
) {
  const id = uuidv7(at(minute).getTime(), randomBytes(10));
  const response = await from.post('/sync/upload', {
    entries: [
      {
        opId: randomBytes(8).toString('hex'),
        op: 'PUT',
        table,
        id,
        data,
        createdAt: at(minute).toISOString(),
        createdBy: person.userId,
      },
    ],
  });
  const body = await read<{ results: { status: string; code?: string }[] }>(response);
  return { id, ...body.results[0]! };
}
const byManager = (table: string, minute: number, data: object) =>
  put(table, minute, data, world.manager, manager);

/** Opens A at 1000.50 and B at 2000 for the attendant. */
async function open(mode = 'per_transaction', person = world.attendant, from = attendant) {
  const shift = await put(
    'shifts',
    0,
    {
      attendant_id: person.userId,
      mode,
      nozzles: JSON.stringify([
        { nozzle_id: nozzleA, opening_meter: '1000.50', previous_meter: '1000.50' },
        { nozzle_id: nozzleB, opening_meter: '2000', previous_meter: '2000' },
      ]),
    },
    person,
    from,
  );
  expect(shift).toMatchObject({ status: 'applied' });
  return shift.id;
}
/** 10 litres at ₦950. */
const sale = (shiftId: string, method: string) => ({
  shift_id: shiftId,
  nozzle_id: nozzleA,
  entered_as: 'litres',
  quantity_milli: '10000',
  unit_price_kobo: '95000',
  amount_kobo: '950000',
  method,
});
/** 100 litres on A and 20.5 on B at ₦950: ₦114,475 expected. */
const closing = (shiftId: string, cash: string, more: object = {}) => ({
  shift_id: shiftId,
  nozzles: JSON.stringify([
    { nozzle_id: nozzleA, closing_meter: '1100.50' },
    { nozzle_id: nozzleB, closing_meter: '2020.50' },
  ]),
  declared_cash_kobo: cash,
  expected_cash_kobo: '11447500',
  ...more,
});
const status = async (shiftId: string) =>
  (await rows<{ status: string }>('SELECT status FROM shifts WHERE id = $1', [shiftId]))[0]!.status;
const declarations = () =>
  rows<Record<string, unknown>>(
    `SELECT id, attempt, card_kobo, transfer_kobo, expected_sales_kobo, expected_cash_kobo, declared_cash_kobo,
       variance_kobo, band, cash_count, created_by
     FROM shift_declarations WHERE tenant_id = $1 ORDER BY attempt`,
  );
const waiting = async (client: ApiClient) =>
  read<ShiftApproval[]>(await client.get('/shifts/approvals'));
const dayOf = async (shiftId: string) =>
  (
    await rows<{ day: string }>('SELECT trading_day::text AS day FROM shifts WHERE id = $1', [
      shiftId,
    ])
  )[0]!.day;
const report = async (client: ApiClient, shiftId: string) =>
  client.get(`/shifts/reports?stationId=${world.stationId}&tradingDay=${await dayOf(shiftId)}`);
const decide = (client: ApiClient, declarationId: string, decision: string, comment = 'Counted') =>
  client.post(`/shifts/approvals/${declarationId}/decision`, { decision, comment });

describe('closing a shift', () => {
  it('SHF-09 BR-SHF-02 BR-SHF-04 BR-SHF-06 works out sales by the meters and cash after card, transfer and voids', async () => {
    const shiftId = await open();
    await put('fuel_sales', 1, sale(shiftId, 'card'));
    await put('fuel_sales', 2, sale(shiftId, 'transfer'));
    await put('fuel_sales', 3, sale(shiftId, 'cash'));
    const wrong = await put('fuel_sales', 4, sale(shiftId, 'card'));
    await put('fuel_sale_voids', 5, { sale_id: wrong.id, reason: 'wrong_amount' });

    // ₦114,475 − ₦9,500 card − ₦9,500 transfer = ₦95,475.
    const closed = await put('shift_closings', 50, {
      ...closing(shiftId, '9547500'),
      expected_cash_kobo: '9547500',
    });
    expect(closed).toMatchObject({ status: 'applied' });
    expect(await status(shiftId)).toBe('closed');
    expect(await declarations()).toEqual([
      {
        id: closed.id,
        attempt: 1,
        card_kobo: '950000',
        transfer_kobo: '950000',
        expected_sales_kobo: '11447500',
        expected_cash_kobo: '9547500',
        declared_cash_kobo: '9547500',
        variance_kobo: '0',
        band: 'automatic',
        cash_count: null,
        created_by: world.attendant.userId,
      },
    ]);
    expect(
      await rows(
        `SELECT nozzle_id, segment, price_kobo, end_meter, returned_milli, sold_milli, value_kobo, estimated
         FROM shift_closing_segments WHERE tenant_id = $1 ORDER BY sold_milli DESC`,
      ),
    ).toEqual([
      {
        nozzle_id: nozzleA,
        segment: 0,
        price_kobo: '95000',
        end_meter: '1100.50',
        returned_milli: '0',
        sold_milli: '100000',
        value_kobo: '9500000',
        estimated: false,
      },
      {
        nozzle_id: nozzleB,
        segment: 0,
        price_kobo: '95000',
        end_meter: '2020.50',
        returned_milli: '0',
        sold_milli: '20500',
        value_kobo: '1947500',
        estimated: false,
      },
    ]);
    // The next shift starts from these readings (BR-SHF-03).
    expect(
      await rows('SELECT meter_reading FROM nozzles WHERE tenant_id = $1 ORDER BY meter_reading'),
    ).toEqual([{ meter_reading: '1100.50' }, { meter_reading: '2020.50' }]);
    const [entry] = await rows<{ before: object; after: object }>(
      `SELECT before, after FROM audit_log WHERE tenant_id = $1 AND action = 'shift.close'`,
    );
    expect(entry).toMatchObject({
      before: { status: 'open' },
      after: { status: 'closed', varianceKobo: '0', closingId: closed.id },
    });
    expect(entry!.after).not.toHaveProperty('shownExpectedCashKobo');
  });

  it('SHF-09 refuses a closing meter below the opening one, a missing nozzle and a nozzle of no such shift', async () => {
    const shiftId = await open();
    const meters = (nozzles: object[]) =>
      closing(shiftId, '0', { nozzles: JSON.stringify(nozzles) });
    const a = { nozzle_id: nozzleA, closing_meter: '1100.50' };
    expect(
      await put(
        'shift_closings',
        50,
        meters([a, { nozzle_id: nozzleB, closing_meter: '1999.99' }]),
      ),
    ).toMatchObject({ status: 'rejected', code: 'METER_WENT_DOWN' });
    expect(await put('shift_closings', 50, meters([a]))).toMatchObject({
      status: 'rejected',
      code: 'CLOSING_METER_MISSING',
    });
    expect(
      await put(
        'shift_closings',
        50,
        meters([a, { nozzle_id: world.stationId, closing_meter: '5' }]),
      ),
    ).toMatchObject({ status: 'rejected', code: 'CLOSING_METER_MISSING' });
    expect(await status(shiftId)).toBe('open');
    expect(await rows('SELECT id FROM shift_closings WHERE tenant_id = $1')).toEqual([]);
  });

  it('SHF-09 takes a lower closing meter when the meter was reset during the shift', async () => {
    const shiftId = await open();
    await rows(
      `INSERT INTO meter_resets (tenant_id, station_id, nozzle_id, old_reading, old_final, new_start, reason, created_by, created_at)
       VALUES ($1, $2, $3, '1000.50', '1050.50', '0', 'New meter', $4, $5) RETURNING id`,
      [world.tenantId, world.stationId, nozzleA, world.manager.userId, at(20)],
    );
    // A: 50 litres before the reset and 50 after it.
    expect(
      await put(
        'shift_closings',
        50,
        closing(shiftId, '11447500', {
          nozzles: JSON.stringify([
            { nozzle_id: nozzleA, closing_meter: '50' },
            { nozzle_id: nozzleB, closing_meter: '2020.50' },
          ]),
        }),
      ),
    ).toMatchObject({ status: 'applied' });
    expect((await declarations())[0]).toMatchObject({ expected_sales_kobo: '11447500' });
  });

  it('BR-SHF-05 does not close over a price change whose meter reading is missing', async () => {
    const shiftId = await open();
    await price(96000, at(10));
    expect(await put('shift_closings', 50, closing(shiftId, '11447500'))).toMatchObject({
      status: 'rejected',
      code: 'INTERIM_READING_MISSING',
    });
  });

  it('BR-SHF-04 SET-10 a price cancelled before it started plays no part in a shift', async () => {
    const cancelled = (from: Date) =>
      rows(
        `INSERT INTO prices
           (tenant_id, product_id, price_kobo, effective_at, set_by, set_at, cancelled_at, cancelled_by)
         VALUES ($1, $2, 96000, $3, $4, $5, $6, $4) RETURNING id`,
        [
          world.tenantId,
          pms,
          from,
          world.owner.userId,
          new Date(from.getTime() - 7_200_000),
          new Date(from.getTime() - 3_600_000),
        ],
      );
    // One would have been in force at the opening, the other would have started during the shift.
    await cancelled(at(-5));
    await cancelled(at(10));
    const shiftId = await open();
    expect(await put('fuel_sales', 20, sale(shiftId, 'cash'))).toMatchObject({ status: 'applied' });
    expect(await put('shift_closings', 50, closing(shiftId, '11447500'))).toMatchObject({
      status: 'applied',
    });
    expect((await declarations())[0]).toMatchObject({
      expected_sales_kobo: '11447500',
      variance_kobo: '0',
    });
    expect(await status(shiftId)).toBe('closed');
  });

  it('SHF-09 ROLE-02 an attendant closes only their own shift; a manager closes any', async () => {
    const managers = await open('per_transaction', world.manager, manager);
    expect(await put('shift_closings', 50, closing(managers, '11447500'))).toMatchObject({
      status: 'rejected',
      code: 'PERMISSION_DENIED',
    });
    expect(await byManager('shift_closings', 50, closing(managers, '11447500'))).toMatchObject({
      status: 'applied',
    });
    const attendants = await put('shifts', 51, {
      attendant_id: world.attendant.userId,
      mode: 'per_transaction',
      nozzles: JSON.stringify([
        { nozzle_id: nozzleA, opening_meter: '1100.50', previous_meter: '1100.50' },
      ]),
    });
    expect(
      await byManager('shift_closings', 52, {
        ...closing(attendants.id, '0'),
        nozzles: JSON.stringify([{ nozzle_id: nozzleA, closing_meter: '1100.50' }]),
      }),
    ).toMatchObject({ status: 'applied' });
  });

  it('SHF-09 a closed shift takes no more sales, voids or closings', async () => {
    const shiftId = await open();
    const sold = await put('fuel_sales', 1, sale(shiftId, 'cash'));
    expect(await put('shift_closings', 50, closing(shiftId, '11447500'))).toMatchObject({
      status: 'applied',
    });
    const closed = { status: 'rejected', code: 'SHIFT_CLOSED' };
    expect(await put('fuel_sales', 51, sale(shiftId, 'cash'))).toMatchObject(closed);
    expect(
      await put('fuel_sale_voids', 51, { sale_id: sold.id, reason: 'wrong_amount' }),
    ).toMatchObject(closed);
    expect(await put('shift_closings', 51, closing(shiftId, '0'))).toMatchObject(closed);
  });

  it('SHF-01 a shift does not open on a product with no price', async () => {
    const { products } = await read<{ products: { id: string; presetKey: string }[] }>(
      await owner.get('/products'),
    );
    const tankId = await made(`/stations/${world.stationId}/tanks`, {
      name: 'Tank 2',
      productId: products.find((product) => product.presetKey === 'AGO')!.id,
      capacityMilli: '33000000',
    });
    await made(`/stations/${world.stationId}/pumps`, {
      name: 'Pump 2',
      nozzles: [{ name: 'A', tankId, startingMeter: '5' }],
    });
    const [unpriced] = await rows<{ id: string }>('SELECT id FROM nozzles WHERE tank_id = $1', [
      tankId,
    ]);
    expect(
      await put('shifts', 0, {
        attendant_id: world.attendant.userId,
        mode: 'totals',
        nozzles: JSON.stringify([
          { nozzle_id: unpriced!.id, opening_meter: '5', previous_meter: '5' },
        ]),
      }),
    ).toMatchObject({ status: 'rejected', code: 'NO_PRICE' });
  });
});

describe('declaring the cash', () => {
  it('SHF-07 BR-SHF-11 in totals mode the card and transfer totals are entered and cash is the rest', async () => {
    const shiftId = await open('totals');
    expect(await put('shift_closings', 50, closing(shiftId, '0'))).toMatchObject({
      status: 'rejected',
      code: 'INVALID_RECORD',
    });
    expect(
      await put(
        'shift_closings',
        50,
        closing(shiftId, '6447500', { card_kobo: '3000000', transfer_kobo: '2000000' }),
      ),
    ).toMatchObject({ status: 'applied' });
    expect((await declarations())[0]).toMatchObject({
      card_kobo: '3000000',
      transfer_kobo: '2000000',
      expected_cash_kobo: '6447500',
      variance_kobo: '0',
    });
    // The device showed ₦114,475 as expected; the server's figure is the one that counts.
    const [entry] = await rows<{ after: object }>(
      `SELECT after FROM audit_log WHERE tenant_id = $1 AND action = 'shift.close'`,
    );
    expect(entry!.after).toMatchObject({ shownExpectedCashKobo: '11447500' });
  });

  it('SHF-07 a shift that records single sales takes no totals', async () => {
    const shiftId = await open();
    expect(
      await put(
        'shift_closings',
        50,
        closing(shiftId, '11447500', { card_kobo: '0', transfer_kobo: '0' }),
      ),
    ).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });
  });

  it('SHF-10 keeps a count by denomination, and refuses one that does not add up', async () => {
    const shiftId = await open();
    const counted = (coins: string) =>
      closing(shiftId, '11447500', {
        cash_count: JSON.stringify({ notes: { 1000: 114, 200: 2, 50: 1 }, coins_kobo: coins }),
      });
    expect(await put('shift_closings', 50, counted('2000'))).toMatchObject({
      status: 'rejected',
      code: 'INVALID_RECORD',
    });
    expect(await put('shift_closings', 50, counted('2500'))).toMatchObject({ status: 'applied' });
    expect((await declarations())[0]).toMatchObject({
      cash_count: { notes: { 1000: 114, 200: 2, 50: 1 }, coinsKobo: '2500' },
    });
  });

  it.each([
    ['₦1,000 short closes by itself', '11347500', 'automatic', 'closed'],
    ['₦1,000.01 short needs a manager', '11347499', 'manager', 'pending_approval'],
    ['₦10,000 over needs a manager', '12447500', 'manager', 'pending_approval'],
    ['₦10,000.01 over needs the owner', '12447501', 'owner', 'pending_approval'],
  ])('BR-SHF-07 BR-SHF-08 %s', async (_name, cash, band, then) => {
    const shiftId = await open();
    expect(await put('shift_closings', 50, closing(shiftId, cash))).toMatchObject({
      status: 'applied',
    });
    expect(await declarations()).toMatchObject([
      { variance_kobo: (BigInt(cash) - 11447500n).toString(), band },
    ]);
    expect(await status(shiftId)).toBe(then);
  });

  it('BR-SHF-08 the owner changes the limits, audited, and the next closing uses them', async () => {
    const limits = { varianceTier1Kobo: '0', varianceTier2Kobo: '50000' };
    expect((await managerWeb.patch('/settings', limits)).status).toBe(403);
    expect((await owner.patch('/settings', { varianceTier1Kobo: '0' })).status).toBe(400);
    expect(
      (await owner.patch('/settings', { varianceTier1Kobo: '2', varianceTier2Kobo: '1' })).status,
    ).toBe(400);
    const changed = await owner.patch('/settings', limits);
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject(limits);
    expect(
      await rows(
        `SELECT before, after FROM audit_log WHERE tenant_id = $1 AND action = 'settings.update'`,
      ),
    ).toEqual([
      { before: { varianceTier1Kobo: '100000', varianceTier2Kobo: '1000000' }, after: limits },
    ]);
    const shiftId = await open();
    await put('shift_closings', 50, closing(shiftId, '11447499'));
    expect((await declarations())[0]).toMatchObject({ band: 'manager' });
  });
});

describe('approving a variance', () => {
  /** The attendant closes ₦5,000 short: a manager must decide. */
  async function short(cash = '10947500') {
    const shiftId = await open();
    const closed = await put('shift_closings', 50, closing(shiftId, cash));
    expect(closed).toMatchObject({ status: 'applied' });
    return { shiftId, declarationId: closed.id };
  }

  it('SHF-11 while the variance waits the nozzles open in a new shift', async () => {
    const { shiftId } = await short();
    expect(await status(shiftId)).toBe('pending_approval');
    expect(
      await put('shifts', 51, {
        attendant_id: world.attendant.userId,
        mode: 'per_transaction',
        nozzles: JSON.stringify([
          { nozzle_id: nozzleA, opening_meter: '1100.50', previous_meter: '1100.50' },
        ]),
      }),
    ).toMatchObject({ status: 'applied' });
  });

  it('SHF-12 RPT-01 the owner may also decide a shortage within the manager’s limit', async () => {
    // Product owner, 25 Dec 2026: the owner's Needs you also lists the shortages a station manager may approve.
    const { shiftId } = await short();
    expect(await waiting(owner)).toMatchObject([
      { shiftId, band: 'manager', canDecide: true, waitingFor: 'decision' },
    ]);
  });

  it('SHF-12 a manager approves in the back office, with a comment, and the shift closes', async () => {
    const { shiftId, declarationId } = await short();
    expect(await waiting(managerWeb)).toMatchObject([
      {
        shiftId,
        stationId: world.stationId,
        attendantName: world.attendant.name,
        canDecide: true,
        waitingFor: 'decision',
        declarations: [{ id: declarationId, varianceKobo: '-500000', decision: null }],
      },
    ]);
    expect((await decide(managerWeb, declarationId, 'approve', ' ')).status).toBe(400);
    expect((await decide(managerWeb, declarationId, 'approve', 'Change given')).status).toBe(204);
    expect(await status(shiftId)).toBe('closed');
    expect(await waiting(managerWeb)).toEqual([]);
    expect(
      await rows(
        `SELECT decision, comment, decided_by, self_approved, device_id, decided_at IS NOT NULL AS timed
         FROM shift_decisions WHERE tenant_id = $1`,
      ),
    ).toEqual([
      {
        decision: 'approve',
        comment: 'Change given',
        decided_by: world.manager.userId,
        self_approved: false,
        device_id: null,
        timed: true,
      },
    ]);
    expect(
      await rows(
        `SELECT reason, after->>'varianceKobo' AS variance FROM audit_log
         WHERE tenant_id = $1 AND action = 'shift.variance.approve'`,
      ),
    ).toEqual([{ reason: 'Change given', variance: '-500000' }]);
    expect((await decide(managerWeb, declarationId, 'reject')).status).toBe(409);
  });

  it('SHF-12 a rejected variance goes back for a recount, and the first count is kept', async () => {
    const { shiftId, declarationId } = await short();
    const recount = (cash: string) => ({
      shift_id: shiftId,
      declared_cash_kobo: cash,
      expected_cash_kobo: '11447500',
    });
    expect(await byManager('shift_declarations', 51, recount('11447500'))).toMatchObject({
      status: 'rejected',
      code: 'NO_RECOUNT_NEEDED',
    });
    expect(
      await byManager('shift_decisions', 52, {
        declaration_id: declarationId,
        decision: 'reject',
        comment: 'Count the ₦500 notes again',
      }),
    ).toMatchObject({ status: 'applied' });
    expect(await status(shiftId)).toBe('pending_approval');
    expect(await waiting(managerWeb)).toMatchObject([{ canDecide: false, waitingFor: 'recount' }]);
    expect(await put('shift_declarations', 53, recount('11447500'))).toMatchObject({
      status: 'rejected',
      code: 'PERMISSION_DENIED',
    });
    // ₦2,000 short now: still needs approval, and not from the manager who counted it (ROLE-03).
    const again = await byManager('shift_declarations', 53, recount('11247500'));
    expect(again).toMatchObject({ status: 'applied' });
    expect(await declarations()).toMatchObject([
      { attempt: 1, declared_cash_kobo: '10947500', variance_kobo: '-500000' },
      { attempt: 2, declared_cash_kobo: '11247500', variance_kobo: '-200000' },
    ]);
    expect(await waiting(managerWeb)).toMatchObject([
      { canDecide: false, waitingFor: 'someone_else' },
    ]);
    expect((await decide(managerWeb, again.id, 'approve')).status).toBe(403);
    expect((await decide(owner, again.id, 'approve')).status).toBe(204);
    expect(await status(shiftId)).toBe('closed');
  });

  it('SHF-12 a recount inside the automatic limit closes the shift', async () => {
    const { shiftId, declarationId } = await short();
    expect((await decide(managerWeb, declarationId, 'reject')).status).toBe(204);
    expect(
      await byManager('shift_declarations', 53, {
        shift_id: shiftId,
        declared_cash_kobo: '11447500',
        expected_cash_kobo: '11447500',
      }),
    ).toMatchObject({ status: 'applied' });
    expect(await status(shiftId)).toBe('closed');
  });

  it('BR-SHF-08 only an owner decides above the second limit', async () => {
    const { shiftId, declarationId } = await short('10000000');
    expect(await waiting(managerWeb)).toMatchObject([{ canDecide: false, waitingFor: 'owner' }]);
    const refused = await decide(managerWeb, declarationId, 'approve');
    expect([refused.status, (await read<{ code: string }>(refused)).code]).toEqual([
      403,
      'OWNER_REQUIRED',
    ]);
    expect(
      await byManager('shift_decisions', 51, {
        declaration_id: declarationId,
        decision: 'approve',
        comment: 'ok',
      }),
    ).toMatchObject({ status: 'rejected', code: 'OWNER_REQUIRED' });
    expect(await status(shiftId)).toBe('pending_approval');
    expect((await decide(owner, declarationId, 'approve')).status).toBe(204);
  });

  it('ROLE-03 BR-APR-04 a manager cannot decide their own shift or their own count; attendants decide none', async () => {
    const shiftId = await open('per_transaction', world.manager, manager);
    const closed = await byManager('shift_closings', 50, closing(shiftId, '10947500'));
    const refused = await decide(managerWeb, closed.id, 'approve');
    expect([refused.status, (await read<{ code: string }>(refused)).code]).toEqual([
      403,
      'OWN_VARIANCE',
    ]);
    const attendantWeb = await signIn(baseUrl, world.attendant.email, world.tenantId);
    expect((await decide(attendantWeb, closed.id, 'approve')).status).toBe(403);
    expect((await attendantWeb.get('/shifts/approvals')).status).toBe(403);
    expect(
      await put('shift_decisions', 51, {
        declaration_id: closed.id,
        decision: 'approve',
        comment: 'ok',
      }),
    ).toMatchObject({ status: 'rejected', code: 'PERMISSION_DENIED' });
    expect((await decide(owner, closed.id, 'approve')).status).toBe(204);
  });

  /** After the manager sends a count back, an owner counts the cash themselves. */
  async function countedByOwner(declared: string) {
    const { shiftId, declarationId } = await short();
    expect((await decide(managerWeb, declarationId, 'reject')).status).toBe(204);
    const ownerDevice = await deviceClient(baseUrl, world, world.owner);
    const own = await put(
      'shift_declarations',
      53,
      { shift_id: shiftId, declared_cash_kobo: declared, expected_cash_kobo: '11447500' },
      world.owner,
      ownerDevice,
    );
    expect(own).toMatchObject({ status: 'applied' });
    return { shiftId, own, ownerDevice };
  }

  it('SHF-S4 ROLE-03 an owner cannot decide a count they entered while a manager can, on the web or a device', async () => {
    const { shiftId, own, ownerDevice } = await countedByOwner('11000000');
    expect(await waiting(owner)).toMatchObject([{ canDecide: false, waitingFor: 'someone_else' }]);
    for (const decision of ['approve', 'reject']) {
      const refused = await decide(owner, own.id, decision);
      expect([refused.status, (await read<{ code: string }>(refused)).code]).toEqual([
        403,
        'OWN_VARIANCE',
      ]);
    }
    expect(
      await put(
        'shift_decisions',
        54,
        { declaration_id: own.id, decision: 'approve', comment: 'ok' },
        world.owner,
        ownerDevice,
      ),
    ).toMatchObject({ status: 'rejected', code: 'OWN_VARIANCE' });
    expect(await status(shiftId)).toBe('pending_approval');
    expect(await waiting(managerWeb)).toMatchObject([{ canDecide: true }]);
    expect((await decide(managerWeb, own.id, 'approve')).status).toBe(204);
  });

  it('ROLE-03 BR-APR-04 when nobody else may decide it comes back to the owner, labelled "owner self-approved"', async () => {
    // ₦14,475 short: above the manager's limit, and the tenant has one owner.
    const { own } = await countedByOwner('10000000');
    expect(await waiting(managerWeb)).toMatchObject([{ canDecide: false, waitingFor: 'owner' }]);
    expect(await waiting(owner)).toMatchObject([{ canDecide: true, waitingFor: 'decision' }]);
    expect((await decide(owner, own.id, 'approve', 'Agreed')).status).toBe(204);
    expect(
      await rows(
        `SELECT self_approved FROM shift_decisions WHERE tenant_id = $1 AND decision = 'approve'`,
      ),
    ).toEqual([{ self_approved: true }]);
    expect(
      await rows(
        `SELECT reason FROM audit_log WHERE tenant_id = $1 AND action = 'shift.variance.approve'`,
      ),
    ).toEqual([{ reason: 'owner self-approved: Agreed' }]);
  });

  it('NFR-14 a closing, its declarations and decisions cannot be changed', async () => {
    const { declarationId } = await short();
    expect((await decide(managerWeb, declarationId, 'approve')).status).toBe(204);
    for (const table of [
      'shift_closings',
      'shift_closing_segments',
      'shift_declarations',
      'shift_decisions',
    ])
      await expect(
        rows(`UPDATE ${table} SET station_id = station_id WHERE tenant_id = $1`),
        table,
      ).rejects.toThrow();
  });
});

describe('BR-SHF-05 meter readings at a price change', () => {
  const reading = (shiftId: string, nozzleId: string, meter: string, minute = 10) => ({
    shift_id: shiftId,
    nozzle_id: nozzleId,
    effective_at: at(minute).toISOString(),
    meter,
  });

  it('BR-SHF-05 sells at the old price up to the reading and at the new one after it', async () => {
    const shiftId = await open();
    await price(96000, at(10));
    expect(
      await put('shift_price_readings', 12, reading(shiftId, nozzleA, '1040.50')),
    ).toMatchObject({ status: 'applied' });
    expect(await put('shift_closings', 50, closing(shiftId, '11518000'))).toMatchObject({
      status: 'rejected',
      code: 'INTERIM_READING_MISSING',
    });
    await put('shift_price_readings', 13, reading(shiftId, nozzleB, '2010'));
    expect(await put('shift_closings', 50, closing(shiftId, '11518000'))).toMatchObject({
      status: 'applied',
    });
    // A: 40 l at ₦950 and 60 at ₦960. B: 10 l at ₦950 and 10.5 at ₦960.
    expect((await declarations())[0]).toMatchObject({
      expected_sales_kobo: '11518000',
      variance_kobo: '0',
    });
    expect(
      await rows(
        `SELECT segment, price_kobo, end_meter, sold_milli, estimated FROM shift_closing_segments
         WHERE tenant_id = $1 AND nozzle_id = $2 ORDER BY segment`,
        [world.tenantId, nozzleA],
      ),
    ).toEqual([
      {
        segment: 0,
        price_kobo: '95000',
        end_meter: '1040.50',
        sold_milli: '40000',
        estimated: false,
      },
      {
        segment: 1,
        price_kobo: '96000',
        end_meter: '1100.50',
        sold_milli: '60000',
        estimated: false,
      },
    ]);
    expect(
      await rows('SELECT late_price_reading FROM shift_closings WHERE tenant_id = $1'),
    ).toEqual([{ late_price_reading: false }]);
  });

  it('BR-SHF-05 marks the shift when a reading was entered more than 30 minutes late', async () => {
    const shiftId = await open();
    await price(96000, at(10));
    await put('shift_price_readings', 40, reading(shiftId, nozzleA, '1040.50'));
    await put('shift_price_readings', 41, reading(shiftId, nozzleB, '2010'));
    await put('shift_closings', 50, closing(shiftId, '9000000'));
    expect(
      await rows(
        'SELECT DISTINCT nozzle_id, estimated FROM shift_closing_segments WHERE tenant_id = $1 AND estimated',
      ),
    ).toEqual([{ nozzle_id: nozzleB, estimated: true }]);
    expect((await waiting(owner))[0]).toMatchObject({ latePriceReading: true, testedMilli: '0' });
  });

  it('BR-SHF-05 a wrong reading is put right by entering another; the first one is kept', async () => {
    const shiftId = await open();
    await price(96000, at(10));
    await put('shift_price_readings', 11, reading(shiftId, nozzleA, '1400.50'));
    await put('shift_price_readings', 12, reading(shiftId, nozzleB, '2010'));
    expect(await put('shift_closings', 50, closing(shiftId, '11518000'))).toMatchObject({
      status: 'rejected',
      code: 'METER_WENT_DOWN',
    });
    await put('shift_price_readings', 13, reading(shiftId, nozzleA, '1040.50'));
    expect(await put('shift_closings', 50, closing(shiftId, '11518000'))).toMatchObject({
      status: 'applied',
    });
    expect(await rows('SELECT id FROM shift_price_readings WHERE tenant_id = $1')).toHaveLength(3);
    expect(
      await rows(
        `SELECT action FROM audit_log WHERE tenant_id = $1 AND action = 'shift.price_reading'`,
      ),
    ).toHaveLength(3);
  });

  it('BR-SHF-05 takes a reading only for a price change of an open shift, from its attendant or a manager', async () => {
    const shiftId = await open('per_transaction', world.manager, manager);
    await price(96000, at(10));
    expect(
      await put('shift_price_readings', 12, reading(shiftId, nozzleA, '1040.50')),
    ).toMatchObject({ status: 'rejected', code: 'PERMISSION_DENIED' });
    const refusal = async (data: object, minute = 12) =>
      (await byManager('shift_price_readings', minute, data)).code;
    expect(await refusal(reading(shiftId, nozzleA, '1040.50', 9))).toBe('NO_PRICE_CHANGE');
    // Before the price has changed.
    expect(await refusal(reading(shiftId, nozzleA, '1040.50'), 9)).toBe('NO_PRICE_CHANGE');
    expect(await refusal(reading(shiftId, world.stationId, '5'))).toBe('NOT_FOUND');
    for (const [nozzleId, meter] of [
      [nozzleA, '1040.50'],
      [nozzleB, '2010'],
    ] as const)
      expect(
        await byManager('shift_price_readings', 12, reading(shiftId, nozzleId, meter)),
      ).toMatchObject({ status: 'applied' });
    await byManager('shift_closings', 50, closing(shiftId, '11518000'));
    expect(await refusal(reading(shiftId, nozzleA, '1041'), 51)).toBe('SHIFT_CLOSED');
  });
});

describe('SHF-08 pump tests', () => {
  const test = (shiftId: string, returned = '20000', more: object = {}) => ({
    shift_id: shiftId,
    nozzle_id: nozzleA,
    dispensed_milli: '20000',
    returned_milli: returned,
    witness_staff_number: world.attendant.staffNumber,
    ...more,
  });

  it('SHF-08 BR-SHF-02 what went back to the tank is not sold', async () => {
    const shiftId = await open();
    const tested = await byManager('pump_tests', 20, test(shiftId));
    expect(tested).toMatchObject({ status: 'applied' });
    expect(
      await rows(
        `SELECT nozzle_id, dispensed_milli, returned_milli, witness, witness_id, tested_at, created_by
         FROM pump_tests WHERE tenant_id = $1`,
      ),
    ).toEqual([
      {
        nozzle_id: nozzleA,
        dispensed_milli: '20000',
        returned_milli: '20000',
        witness: world.attendant.name,
        witness_id: world.attendant.userId,
        tested_at: at(20),
        created_by: world.manager.userId,
      },
    ]);
    // ₦114,475 less 20 l at ₦950; ₦90,000 declared, so the owner or a manager sees the test beside it.
    await put('shift_closings', 50, closing(shiftId, '9000000'));
    expect((await declarations())[0]).toMatchObject({ expected_sales_kobo: '9547500' });
    expect((await waiting(owner))[0]).toMatchObject({
      testedMilli: '20000',
      latePriceReading: false,
    });
  });

  it('SHF-08 a test entered by mistake is taken back once, with a reason', async () => {
    const shiftId = await open();
    const tested = await byManager('pump_tests', 20, test(shiftId));
    const takeBack = { reverses_id: tested.id, reason: 'Wrong nozzle' };
    expect(await byManager('pump_tests', 21, { reverses_id: tested.id })).toMatchObject({
      status: 'rejected',
      code: 'INVALID_RECORD',
    });
    const reversal = await byManager('pump_tests', 21, takeBack);
    expect(reversal).toMatchObject({ status: 'applied' });
    expect(await byManager('pump_tests', 22, takeBack)).toMatchObject({ code: 'ALREADY_REVERSED' });
    expect(
      await byManager('pump_tests', 22, { ...takeBack, reverses_id: reversal.id }),
    ).toMatchObject({ code: 'NOT_FOUND' });
    await put('shift_closings', 50, closing(shiftId, '11447500'));
    expect((await declarations())[0]).toMatchObject({ expected_sales_kobo: '11447500' });
    expect(
      await rows(
        `SELECT action, reason FROM audit_log WHERE tenant_id = $1 AND action LIKE 'pump_test.%'
         ORDER BY action`,
      ),
    ).toEqual([
      { action: 'pump_test.record', reason: null },
      { action: 'pump_test.reverse', reason: 'Wrong nozzle' },
    ]);
  });

  it('SHF-08 refuses a test without the permission, a witness or an open shift, or returning too much', async () => {
    const shiftId = await open();
    expect(await put('pump_tests', 20, test(shiftId))).toMatchObject({ code: 'PERMISSION_DENIED' });
    const refusal = async (data: object, minute = 20) =>
      (await byManager('pump_tests', minute, data)).code;
    expect(await refusal(test(shiftId, '20001'))).toBe('INVALID_RECORD');
    expect(await refusal(test(shiftId, '20000', { witness_staff_number: ' ' }))).toBe(
      'INVALID_RECORD',
    );
    await put('shift_closings', 50, closing(shiftId, '11447500'));
    expect(await refusal(test(shiftId), 51)).toBe('SHIFT_CLOSED');
  });

  it('SHF-08 the witness is someone else on the staff of that station (ADR 0007)', async () => {
    const shiftId = await open();
    const refused = async (staffNumber: string) =>
      byManager('pump_tests', 20, test(shiftId, '20000', { witness_staff_number: staffNumber }));
    // An attendant can't record a test, so can't witness their own.
    expect(await put('pump_tests', 20, test(shiftId))).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(await refused(world.manager.staffNumber)).toMatchObject({
      status: 'rejected',
      code: 'WITNESS_IS_RECORDER',
    });
    expect(await refused('9999')).toMatchObject({ code: 'WITNESS_NOT_STAFF' });
    // The owner is staff of every station.
    expect(await refused(world.owner.staffNumber)).toMatchObject({ status: 'applied' });
    // Staff of another station only is not.
    await rows('UPDATE role_assignments SET station_id = $1 WHERE id = $2', [
      world.otherStationId,
      world.attendant.assignmentIds[0],
    ]);
    expect(await refused(world.attendant.staffNumber)).toMatchObject({
      code: 'WITNESS_NOT_STAFF',
      reason: expect.stringContaining(`Staff number ${world.attendant.staffNumber}`),
    });
    expect(await rows('SELECT witness, witness_id FROM pump_tests WHERE tenant_id = $1')).toEqual([
      { witness: world.owner.name, witness_id: world.owner.userId },
    ]);
  });

  it('BR-SHF-02 does not close when more was returned to the tank than the meter moved', async () => {
    const shiftId = await open();
    await byManager('pump_tests', 20, test(shiftId, '150000', { dispensed_milli: '150000' }));
    expect(await put('shift_closings', 50, closing(shiftId, '0'))).toMatchObject({
      status: 'rejected',
      code: 'TESTS_ABOVE_METER',
    });
  });
});

describe('SET-05 a meter replaced around a closing', () => {
  it('SET-05 a late closing does not bring back the reading of a meter replaced since', async () => {
    const shiftId = await open();
    await rows(
      `WITH reset AS (
         INSERT INTO meter_resets (tenant_id, station_id, nozzle_id, old_reading, old_final, new_start, reason, created_by, created_at)
         VALUES ($1, $2, $3, '1000.50', '1100.50', '0', 'New meter', $4, $5) RETURNING nozzle_id
       ) UPDATE nozzles SET meter_reading = '0' FROM reset WHERE nozzles.id = reset.nozzle_id RETURNING nozzles.id`,
      [world.tenantId, world.stationId, nozzleA, world.manager.userId, at(55)],
    );
    expect(await put('shift_closings', 50, closing(shiftId, '11447500'))).toMatchObject({
      status: 'applied',
    });
    expect(await rows('SELECT meter_reading FROM nozzles WHERE id = $1', [nozzleA])).toEqual([
      { meter_reading: '0.00' },
    ]);
  });
});

describe('SHF-13 SHF-15 card terminals and shift reports', () => {
  const terminal = (shiftId: string | null, tradingDay: string, kobo: string, label = 'POS 1') => ({
    // As PowerSync sends it: an empty column is left out.
    ...(shiftId ? { shift_id: shiftId } : {}),
    trading_day: tradingDay,
    label,
    total_kobo: kobo,
  });

  it('SHF-15 reports meters, tests, litres by price, payment totals, variance and approval', async () => {
    const shiftId = await open();
    await put('fuel_sales', 1, sale(shiftId, 'card'));
    await put('fuel_sales', 2, sale(shiftId, 'transfer'));
    await byManager('pump_tests', 3, {
      shift_id: shiftId,
      nozzle_id: nozzleA,
      dispensed_milli: '20000',
      returned_milli: '20000',
      witness_staff_number: world.attendant.staffNumber,
    });
    await price(96000, at(10));
    for (const [nozzle_id, meter] of [
      [nozzleA, '1040.50'],
      [nozzleB, '2010'],
    ])
      await put('shift_price_readings', 12, {
        shift_id: shiftId,
        nozzle_id,
        effective_at: at(10).toISOString(),
        meter,
      });
    expect(await read<ShiftDay>(await report(managerWeb, shiftId))).toMatchObject({
      openShifts: 1,
      shifts: [],
      mayEnter: true,
    });
    // A: 20 l at ₦950 after the test and 60 at ₦960. B: 10 at ₦950 and 10.5 at ₦960. ₦5,000 short.
    const closed = await put('shift_closings', 50, closing(shiftId, '7218000'));
    expect((await decide(managerWeb, closed.id, 'approve', 'Change given')).status).toBe(204);
    const day = await read<ShiftDay>(await report(owner, shiftId));
    expect(day).toMatchObject({
      openShifts: 0,
      card: {
        terminals: [],
        cardSalesKobo: '950000',
        differenceKobo: null,
        alert: false,
        basis: null,
      },
      shifts: [
        {
          shiftId,
          attendantName: world.attendant.name,
          status: 'closed',
          closedAt: at(50).toISOString(),
          nozzles: [
            {
              label: 'Pump 1 A',
              openingMeter: '1000.50',
              closingMeter: '1100.50',
              testedMilli: '20000',
              soldMilli: '80000',
              valueKobo: '7660000',
              prices: [
                { priceKobo: '95000', soldMilli: '20000', valueKobo: '1900000', estimated: false },
                { priceKobo: '96000', soldMilli: '60000', valueKobo: '5760000', estimated: false },
              ],
            },
            { label: 'Pump 1 B', soldMilli: '20500', valueKobo: '1958000' },
          ],
          declarations: [
            {
              expectedSalesKobo: '9618000',
              cardKobo: '950000',
              transferKobo: '950000',
              expectedCashKobo: '7718000',
              varianceKobo: '-500000',
              decision: { decision: 'approve', decidedByName: world.manager.name },
            },
          ],
        },
      ],
    });
    // A device has no names but its attendants', so the decision carries the approver's.
    expect(await rows('SELECT decided_by_name FROM shift_decisions WHERE tenant_id = $1')).toEqual([
      { decided_by_name: world.manager.name },
    ]);
  });

  it('SHF-15 the station app reads an older day with its own sign-in; staff of another station cannot (ADR 0011)', async () => {
    const shiftId = await open();
    expect(await put('shift_closings', 50, closing(shiftId, '11447500'))).toMatchObject({
      status: 'applied',
    });
    // The phone's sign-in, and the answer has the shape the phone checks.
    const answer = shiftDay.parse(await read(await report(manager, shiftId)));
    const role = (
      await rows<{ role: string | null }>(
        'SELECT attendant_role AS role FROM shifts WHERE id = $1',
        [shiftId],
      )
    )[0]!.role;
    expect(role).not.toBeNull();
    expect(answer.shifts).toMatchObject([
      { shiftId, attendantName: world.attendant.name, attendantRole: role },
    ]);
    // An attendant has no `reports.station.view`.
    expect((await report(attendant, shiftId)).status).toBe(403);
    // A manager of another station only does not learn this station exists.
    await rows('UPDATE role_assignments SET station_id = $1 WHERE id = $2', [
      world.otherStationId,
      world.manager.assignmentIds[0],
    ]);
    const elsewhere = await signIn(baseUrl, world.manager.email, world.tenantId);
    expect((await report(elsewhere, shiftId)).status).toBe(404);
  });

  it('SHF-03 a sale at an out-of-date price is kept, valued at the price in force, and shown as price corrected (ADR 0007)', async () => {
    const shiftId = await open();
    await price(96000, at(10));
    for (const [nozzle_id, meter] of [
      [nozzleA, '1040.50'],
      [nozzleB, '2010'],
    ])
      await put('shift_price_readings', 12, {
        shift_id: shiftId,
        nozzle_id,
        effective_at: at(10).toISOString(),
        meter,
      });
    // The device had not heard of the change: it charged ₦950 a litre at minute 20.
    const late = await put('fuel_sales', 20, sale(shiftId, 'cash'));
    expect(late).toMatchObject({ status: 'applied', code: 'PRICE_CORRECTED' });
    // At the price in force, nothing to note.
    expect(
      await put('fuel_sales', 21, {
        ...sale(shiftId, 'cash'),
        unit_price_kobo: '96000',
        amount_kobo: '960000',
      }),
    ).toEqual(expect.not.objectContaining({ code: expect.anything() }));
    expect(
      await rows(
        `SELECT status, code FROM sync_uploads WHERE tenant_id = $1 AND table_name = 'fuel_sales'
         ORDER BY client_created_at`,
      ),
    ).toEqual([
      { status: 'applied', code: 'PRICE_CORRECTED' },
      { status: 'applied', code: null },
    ]);
    // The manager sees it in Needs attention, with both prices; there is nothing to decide.
    const attention = await read<SyncAttentionItem[]>(await managerWeb.get('/sync/attention'));
    expect(attention).toMatchObject([
      {
        table: 'fuel_sales',
        recordId: late.id,
        status: 'applied',
        code: 'PRICE_CORRECTED',
        reason: expect.stringContaining('sold at ₦950.00, but ₦960.00 was in force'),
      },
    ]);
    expect(
      (await managerWeb.post(`/sync/attention/${attention[0]!.id}/approve`, {})).status,
    ).not.toBe(204);
    // The shift report lists it once the shift closes. The expected value still comes from the meters.
    await put('shift_closings', 50, closing(shiftId, '11518000'));
    const day = await read<ShiftDay>(await report(owner, shiftId));
    expect(day.shifts[0]!.priceCorrected).toEqual([
      {
        saleId: late.id,
        label: 'Pump 1 A',
        soldAt: at(20).toISOString(),
        quantityMilli: '10000',
        chargedPriceKobo: '95000',
        chargedKobo: '950000',
        priceInForceKobo: '96000',
        valueKobo: '960000',
      },
    ]);
    // A: 40 l at ₦950 and 60 at ₦960; B: 10 at ₦950 and 10.5 at ₦960.
    expect(day.shifts[0]!.declarations[0]!.expectedSalesKobo).toBe('11518000');
  });

  it('SHF-13 BR-SHF-09 checks terminals against a shift or the day, never adding them, and the last entry counts (ADR 0007)', async () => {
    const shiftId = await open();
    const tradingDay = await dayOf(shiftId);
    await put('fuel_sales', 1, sale(shiftId, 'card'));
    await put('shift_closings', 50, closing(shiftId, '10497500'));
    expect(
      await byManager('terminal_totals', 51, terminal(null, tradingDay, '900000')),
    ).toMatchObject({ status: 'applied' });
    expect(await read<ShiftDay>(await report(owner, shiftId))).toMatchObject({
      card: {
        terminals: [{ label: 'POS 1', totalKobo: '900000' }],
        cardSalesKobo: '950000',
        differenceKobo: '-50000',
        alert: false,
        basis: 'day',
      },
      shifts: [{ card: { differenceKobo: null, basis: 'day' } }],
    });
    const enter = (totalKobo: string, forShift: string | null) =>
      managerWeb.post('/shifts/terminal-totals', {
        stationId: world.stationId,
        shiftId: forShift,
        tradingDay,
        label: 'pos 1',
        totalKobo,
        reason: 'Read from the slip again',
      });
    expect((await enter('890000', null)).status).toBe(200);
    expect(await read<ShiftDay>(await report(owner, shiftId))).toMatchObject({
      card: { terminals: [{ totalKobo: '890000' }], differenceKobo: '-60000', alert: true },
    });
    expect((await enter('950000', shiftId)).status).toBe(200);
    expect(await read<ShiftDay>(await report(owner, shiftId))).toMatchObject({
      // The day's POS 1 total is the figure of record and covers this shift's sales; the shift's own
      // POS 1 total gives its own difference, on its report only.
      card: { cardSalesKobo: '950000', differenceKobo: '-60000', basis: 'day' },
      shifts: [
        { card: { cardSalesKobo: '950000', differenceKobo: '0', alert: false, basis: 'shift' } },
      ],
    });
    expect(
      await rows(
        `SELECT after->>'totalKobo' AS total FROM audit_log
         WHERE tenant_id = $1 AND action = 'shift.terminal_total'`,
      ),
    ).toHaveLength(3);
  });

  it('SHF-13 BR-SHF-09 a total that replaces another needs a reason and shows as corrected (PRD-GAPS 10)', async () => {
    const shiftId = await open();
    const tradingDay = await dayOf(shiftId);
    await put('fuel_sales', 1, sale(shiftId, 'card'));
    await put('shift_closings', 50, closing(shiftId, '10497500'));
    const enter = (totalKobo: string, reason?: string, client = managerWeb) =>
      client.post('/shifts/terminal-totals', {
        stationId: world.stationId,
        shiftId: null,
        tradingDay,
        label: 'POS 1',
        totalKobo,
        ...(reason === undefined ? {} : { reason }),
      });
    const day = async () => (await read<ShiftDay>(await report(owner, shiftId))).card;
    expect((await enter('900000')).status).toBe(200);
    const refused = await enter('950000', '  ');
    expect(refused.status).toBe(400);
    expect(await read(refused)).toMatchObject({
      code: 'REASON_REQUIRED',
      message: expect.stringContaining('₦9,500.00 in place of ₦9,000.00') as string,
    });
    // The same total again changes nothing, so it needs no reason and shows nothing.
    expect((await enter('900000')).status).toBe(200);
    expect((await day()).terminals).toMatchObject([{ totalKobo: '900000', changes: [] }]);
    expect((await enter('950000', 'One slip was missed')).status).toBe(200);
    expect(await day()).toMatchObject({
      differenceKobo: '0',
      terminals: [
        {
          totalKobo: '950000',
          changes: [
            {
              beforeKobo: '900000',
              totalKobo: '950000',
              byName: world.manager.name,
              reason: 'One slip was missed',
              late: false,
            },
          ],
        },
      ],
    });
    const audits = await rows<{ before: object | null; reason: string | null }>(
      `SELECT before, reason FROM audit_log WHERE tenant_id = $1 AND action = 'shift.terminal_total' ORDER BY seq`,
    );
    expect(audits.at(-1)).toMatchObject({
      before: { totalKobo: '900000' },
      reason: 'One slip was missed',
    });
  });

  it('SHF-13 after the trading day only an owner replaces a total; one made before and sent later is flagged (PRD-GAPS 10)', async () => {
    const shiftId = await open();
    const today = await dayOf(shiftId);
    await put('shift_closings', 50, closing(shiftId, '11447500'));
    await byManager('terminal_totals', 51, terminal(null, today, '900000'));
    // As if it was all entered yesterday.
    await rows(
      `WITH t AS (UPDATE terminal_totals SET trading_day = trading_day - 1, entered_at = entered_at - interval '1 day'
                   WHERE tenant_id = $1)
       UPDATE shifts SET trading_day = trading_day - 1 WHERE tenant_id = $1`,
    );
    const tradingDay = await dayOf(shiftId);
    const enter = (client: ApiClient, totalKobo: string, label = 'POS 1') =>
      client.post('/shifts/terminal-totals', {
        stationId: world.stationId,
        shiftId: null,
        tradingDay,
        label,
        totalKobo,
        reason: 'Misread',
      });
    const day = async (client: ApiClient) => read<ShiftDay>(await report(client, shiftId));
    expect(await day(managerWeb)).toMatchObject({ mayEnter: true, mayReplace: false });
    expect(await day(owner)).toMatchObject({ mayReplace: true });
    expect((await enter(managerWeb, '910000')).status).toBe(403);
    expect(
      await byManager('terminal_totals', 52, {
        ...terminal(null, tradingDay, '910000'),
        reason: 'x',
      }),
    ).toMatchObject({ status: 'rejected', code: 'OWNER_REQUIRED' });
    // A first total of another terminal replaces nothing.
    expect((await enter(managerWeb, '100', 'POS 2')).status).toBe(200);
    // Made on the phone an hour after the first, yesterday, and sent now.
    const late = await byManager('terminal_totals', 53 - 24 * 60, {
      ...terminal(null, tradingDay, '920000'),
      reason: 'Read again',
    });
    expect(late).toMatchObject({ status: 'applied', code: 'TERMINAL_TOTAL_CHANGED' });
    expect(late).toMatchObject({
      reason: expect.stringContaining('arrived after') as string,
    });
    expect((await enter(owner, '930000')).status).toBe(200);
    expect((await day(owner)).card.terminals.find(({ label }) => label === 'POS 1')).toMatchObject({
      totalKobo: '930000',
      changes: [
        { beforeKobo: '900000', totalKobo: '920000', late: true },
        { beforeKobo: '920000', totalKobo: '930000', late: false, byName: world.owner.name },
      ],
    });
    const listed = await read<{ items: { code: string }[] } | { code: string }[]>(
      await managerWeb.get(`/sync/attention?stationId=${world.stationId}`),
    );
    expect(JSON.stringify(listed)).toContain('TERMINAL_TOTAL_CHANGED');
  });

  it('SHF-13 a phone that did not know of the total before is not refused, and is flagged (PRD-GAPS 10)', async () => {
    const shiftId = await open();
    const tradingDay = await dayOf(shiftId);
    await put('shift_closings', 50, closing(shiftId, '11447500'));
    await byManager('terminal_totals', 51, terminal(shiftId, tradingDay, '900000'));
    expect(
      await byManager('terminal_totals', 52, terminal(shiftId, tradingDay, '910000')),
    ).toMatchObject({
      status: 'applied',
      code: 'TERMINAL_TOTAL_CHANGED',
      reason: expect.stringContaining('No reason was given') as string,
    });
    // Made before the one that counts: it is only what was before it.
    expect(
      await byManager('terminal_totals', 51.5, terminal(shiftId, tradingDay, '905000')),
    ).toEqual({
      id: expect.any(String) as string,
      opId: expect.any(String) as string,
      status: 'applied',
    });
    expect(
      (await read<ShiftDay>(await report(owner, shiftId))).shifts[0]!.card.terminals,
    ).toMatchObject([
      {
        totalKobo: '910000',
        changes: [
          { beforeKobo: '900000', totalKobo: '905000', reason: null },
          { beforeKobo: '905000', totalKobo: '910000', reason: null },
        ],
      },
    ]);
  });

  it('SHF-13 ROLE-02 only a manager enters totals, for a day that has started and a shift of the station', async () => {
    const shiftId = await open();
    const tradingDay = await dayOf(shiftId);
    expect(await put('terminal_totals', 51, terminal(shiftId, tradingDay, '1'))).toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    const attendantWeb = await signIn(baseUrl, world.attendant.email, world.tenantId);
    expect((await report(attendantWeb, shiftId)).status).toBe(403);
    const refusal = async (data: object) => (await byManager('terminal_totals', 51, data)).code;
    expect(await refusal(terminal(null, '2099-01-01', '1'))).toBe('INVALID_RECORD');
    expect(await refusal(terminal(null, tradingDay, '-1'))).toBe('INVALID_RECORD');
    expect(await refusal(terminal(null, tradingDay, '1', ' '))).toBe('INVALID_RECORD');
    expect(await refusal(terminal(world.stationId, tradingDay, '1'))).toBe('NOT_FOUND');
  });

  it('SHF-15 a closed shift leaves the devices when one opens two trading days later', async () => {
    // Minutes 0 to 54 in one trading day, whatever the hour: run between 06:06 and 07:00 Lagos they would cross 06:00.
    moved = minutesIntoOneDay(start, 0, 54);
    const shiftId = await open();
    await put('shift_closings', 50, closing(shiftId, '11447500'));
    const tradingDay = await dayOf(shiftId);
    await byManager('terminal_totals', 51, terminal(null, tradingDay, '0'));
    const opened = (minute: number) =>
      put('shifts', minute, {
        attendant_id: world.attendant.userId,
        mode: 'totals',
        nozzles: JSON.stringify([
          { nozzle_id: nozzleA, opening_meter: '1100.50', previous_meter: '1100.50' },
        ]),
      });
    const left = () =>
      rows(
        `SELECT (SELECT off_device_at IS NOT NULL FROM shifts WHERE id = $2) AS shift,
           (SELECT off_device_at IS NOT NULL FROM terminal_totals WHERE tenant_id = $1) AS terminal`,
        [world.tenantId, shiftId],
      );
    const back = (days: number) =>
      rows(
        `WITH t AS (UPDATE terminal_totals SET trading_day = trading_day - $2::int WHERE tenant_id = $1)
         UPDATE shifts SET trading_day = trading_day - $2::int WHERE id = $3 RETURNING id`,
        [world.tenantId, days, shiftId],
      );
    await back(1);
    const next = await opened(52);
    expect(next).toMatchObject({ status: 'applied' });
    expect(await left()).toEqual([{ shift: false, terminal: false }]);
    await put('shift_closings', 53, {
      ...closing(next.id, '0'),
      card_kobo: '0',
      transfer_kobo: '0',
      nozzles: JSON.stringify([{ nozzle_id: nozzleA, closing_meter: '1100.50' }]),
    });
    await back(1);
    expect(await opened(54)).toMatchObject({ status: 'applied' });
    expect(await left()).toEqual([{ shift: true, terminal: true }]);
  });
});

describe('SHF-17 reopening and correcting a closed shift', () => {
  const reopen = (client: ApiClient, shiftId: string, reason = 'Meter A misread') =>
    client.post(`/shifts/${shiftId}/reopen`, { reason });
  /** A really closed at 1090.50: 90 litres there and 20.5 on B, ₦104,975. */
  const correction = (cash: string, more: object = {}) => ({
    nozzles: [
      { nozzleId: nozzleA, openingMeter: '1000.50', closingMeter: '1090.50' },
      { nozzleId: nozzleB, openingMeter: '2000', closingMeter: '2020.50' },
    ],
    cardKobo: '0',
    transferKobo: '0',
    declaredCashKobo: cash,
    ...more,
  });
  const correct = (client: ApiClient, shiftId: string, body: object) =>
    client.post(`/shifts/${shiftId}/corrections`, body);
  /** Closed with the wrong meter and, so it seemed, ₦9,500 short; a manager approved that. */
  const closedWrong = async () => {
    const shiftId = await open();
    const { id } = await put('shift_closings', 50, closing(shiftId, '10497500'));
    expect((await decide(managerWeb, id, 'approve', 'Till short')).status).toBe(204);
    expect(await status(shiftId)).toBe('closed');
    return { shiftId, closingId: id };
  };
  const meterA = async () =>
    (
      await rows<{ meter: string }>('SELECT meter_reading AS meter FROM nozzles WHERE id = $1', [
        nozzleA,
      ])
    )[0]!.meter;
  const code = async (response: Response) => ({
    status: response.status,
    code: (await read<{ code?: string }>(response)).code,
  });

  it('SHF-17 BR-SHF-12 an owner reopens with a reason and corrects; both versions stay', async () => {
    const { shiftId, closingId } = await closedWrong();
    expect((await reopen(owner, shiftId, ' ')).status).toBe(400);
    expect((await reopen(owner, shiftId)).status).toBe(204);
    expect(await status(shiftId)).toBe('reopened');
    // Until it is corrected the figures stay those of the version that was wrong.
    expect(await read<ShiftDay>(await report(owner, shiftId))).toMatchObject({
      openShifts: 0,
      mayReopen: true,
      shifts: [
        {
          status: 'reopened',
          version: 1,
          earlier: [],
          reopened: { reason: 'Meter A misread', byName: world.owner.name },
          declarations: [{ varianceKobo: '-950000' }],
        },
      ],
    });
    const response = await correct(owner, shiftId, correction('10497500'));
    expect(response.status).toBe(204);
    expect(await status(shiftId)).toBe('closed');
    expect(await read<ShiftDay>(await report(managerWeb, shiftId))).toMatchObject({
      mayReopen: false,
      shifts: [
        {
          status: 'closed',
          version: 2,
          reopened: null,
          // The shift still ended when it ended.
          closedAt: at(50).toISOString(),
          nozzles: [
            { nozzleId: nozzleA, closingMeter: '1090.50', soldMilli: '90000' },
            { nozzleId: nozzleB, soldMilli: '20500' },
          ],
          declarations: [
            { expectedSalesKobo: '10497500', varianceKobo: '0', declaredByName: world.owner.name },
          ],
          earlier: [
            {
              version: 1,
              reopened: { reason: 'Meter A misread' },
              nozzles: [{ closingMeter: '1100.50', soldMilli: '100000' }, {}],
              declarations: [{ varianceKobo: '-950000', decision: { comment: 'Till short' } }],
            },
          ],
        },
      ],
    });
    // The next shift starts from the corrected meter (BR-SHF-03).
    expect(await meterA()).toBe('1090.50');
    expect(
      await rows(
        `SELECT action, reason, before->>'varianceKobo' AS was, after->>'varianceKobo' AS now, user_id AS by
         FROM audit_log WHERE tenant_id = $1 AND action IN ('shift.reopen', 'shift.correct') ORDER BY action DESC`,
      ),
    ).toEqual([
      {
        action: 'shift.reopen',
        reason: 'Meter A misread',
        was: null,
        now: null,
        by: world.owner.userId,
      },
      { action: 'shift.correct', reason: null, was: '-950000', now: '0', by: world.owner.userId },
    ]);
    // It can be reopened again, and then there are three versions.
    expect((await reopen(owner, shiftId, 'Again')).status).toBe(204);
    expect((await correct(owner, shiftId, correction('10497500'))).status).toBe(204);
    const [shift] = (await read<ShiftDay>(await report(owner, shiftId))).shifts;
    expect([shift!.version, shift!.earlier.map(({ version }) => version)]).toEqual([3, [1, 2]]);
    expect(closingId).toBeTruthy();
  });

  it('SHF-17 ROLE-02 a manager does not reopen, and only a closed shift is reopened', async () => {
    const shiftId = await open();
    expect(await code(await reopen(owner, shiftId))).toEqual({
      status: 409,
      code: 'SHIFT_NOT_CLOSED',
    });
    await put('shift_closings', 50, closing(shiftId, '10497500'));
    expect((await reopen(owner, shiftId)).status).toBe(409);
    const { id } = (await declarations())[0] as { id: string };
    await decide(managerWeb, id, 'approve');
    expect((await reopen(managerWeb, shiftId)).status).toBe(403);
    expect(await code(await correct(owner, shiftId, correction('0')))).toEqual({
      status: 409,
      code: 'SHIFT_NOT_REOPENED',
    });
    expect((await reopen(owner, shiftId)).status).toBe(204);
    expect((await reopen(owner, shiftId)).status).toBe(409);
    expect((await reopen(owner, world.stationId)).status).toBe(404);
  });

  it('BR-SHF-12 a manager of the station enters the correction but cannot approve its variance, and a later shift that no longer matches raises the meter alert (ADR 0007)', async () => {
    const { shiftId } = await closedWrong();
    const later = await put('shifts', 52, {
      attendant_id: world.attendant.userId,
      mode: 'totals',
      nozzles: JSON.stringify([
        { nozzle_id: nozzleA, opening_meter: '1100.50', previous_meter: '1100.50' },
      ]),
    });
    expect(later).toMatchObject({ status: 'applied' });
    const anomalies = () =>
      rows(
        `SELECT entity_id, params FROM notifications WHERE tenant_id = $1 AND type = 'meter_anomaly'`,
      );
    expect(await anomalies()).toEqual([]);
    // Only the owner reopens; the station's manager may then correct, as the report says.
    expect((await reopen(managerWeb, shiftId)).status).toBe(403);
    expect((await correct(managerWeb, shiftId, correction('0'))).status).toBe(409);
    await reopen(owner, shiftId);
    expect(await read<ShiftDay>(await report(managerWeb, shiftId))).toMatchObject({
      mayReopen: false,
      mayCorrect: true,
    });
    // ₦5,000 above what the corrected meters say.
    expect((await correct(managerWeb, shiftId, correction('10997500'))).status).toBe(204);
    expect(await status(shiftId)).toBe('pending_approval');
    expect(
      await rows(
        `SELECT action, user_id FROM audit_log WHERE tenant_id = $1 AND action = 'shift.correct'`,
      ),
    ).toEqual([{ action: 'shift.correct', user_id: world.manager.userId }]);
    // ROLE-03: the count is the corrector's, so someone else decides it.
    const [item] = await waiting(owner);
    const counted = item!.declarations.at(-1)!;
    expect(counted).toMatchObject({ varianceKobo: '500000' });
    expect(await code(await decide(managerWeb, counted.id, 'approve'))).toMatchObject({
      code: 'OWN_VARIANCE',
    });
    expect((await decide(owner, counted.id, 'approve', 'Checked')).status).toBe(204);
    // The later shift keeps the meter it opened at, and says it no longer follows on.
    expect(await meterA()).toBe('1100.50');
    expect(await anomalies()).toEqual([
      {
        entity_id: later.id,
        params: expect.objectContaining({ meter: '1100.50', previousMeter: '1090.50' }),
      },
    ]);
  });

  it('SHF-17 a reopened shift takes no sales or counts from a device', async () => {
    const { shiftId } = await closedWrong();
    await reopen(owner, shiftId);
    expect(await put('fuel_sales', 51, sale(shiftId, 'cash'))).toMatchObject({
      code: 'SHIFT_CLOSED',
    });
    const recount = { shift_id: shiftId, declared_cash_kobo: '1', expected_cash_kobo: '1' };
    expect(await byManager('shift_declarations', 52, recount)).toMatchObject({
      code: 'NO_RECOUNT_NEEDED',
    });
  });

  it('SHF-17 BR-SHF-08 the difference of a correction is approved again, and an old count decides nothing', async () => {
    const shiftId = await open();
    // Closed by itself: this count never needed a decision.
    const first = await put('shift_closings', 50, closing(shiftId, '11447500'));
    expect(await status(shiftId)).toBe('closed');
    await reopen(owner, shiftId);
    // ₦5,000 above what the corrected meters say.
    expect((await correct(owner, shiftId, correction('10997500'))).status).toBe(204);
    expect(await status(shiftId)).toBe('pending_approval');
    expect((await decide(managerWeb, first.id, 'approve')).status).toBe(409);
    const [item] = await waiting(managerWeb);
    expect(item).toMatchObject({ declarations: [{ varianceKobo: '500000' }] });
    expect(
      (await decide(managerWeb, item!.declarations.at(-1)!.id, 'reject', 'Count again')).status,
    ).toBe(204);
    expect(
      await byManager('shift_declarations', 55, {
        shift_id: shiftId,
        declared_cash_kobo: '10497500',
        expected_cash_kobo: '10497500',
      }),
    ).toMatchObject({ status: 'applied' });
    expect(await status(shiftId)).toBe('closed');
  });

  it('SHF-17 BR-SHF-06 corrected card and transfer totals count, also at the recount', async () => {
    const shiftId = await open();
    await put('fuel_sales', 1, sale(shiftId, 'card'));
    await put('shift_closings', 50, closing(shiftId, '10497500'));
    await reopen(owner, shiftId);
    // The meters were right; a ₦9,500 transfer was recorded as cash.
    const right = [
      { nozzleId: nozzleA, openingMeter: '1000.50', closingMeter: '1100.50' },
      { nozzleId: nozzleB, openingMeter: '2000', closingMeter: '2020.50' },
    ];
    const totals = { nozzles: right, cardKobo: '950000', transferKobo: '950000' };
    expect((await correct(owner, shiftId, correction('9000000', totals))).status).toBe(204);
    const [item] = await waiting(owner);
    expect(item).toMatchObject({
      declarations: [{ expectedCashKobo: '9547500', varianceKobo: '-547500' }],
    });
    // ROLE-03: the owner entered the correction, so the manager decides on it.
    await decide(managerWeb, item!.declarations.at(-1)!.id, 'reject', 'Count again');
    await byManager('shift_declarations', 55, {
      shift_id: shiftId,
      declared_cash_kobo: '9547500',
      expected_cash_kobo: '9547500',
    });
    expect(await status(shiftId)).toBe('closed');
    const last = (await read<ShiftDay>(await report(owner, shiftId))).shifts[0]!;
    expect(last.declarations.at(-1)).toMatchObject({
      cardKobo: '950000',
      transferKobo: '950000',
      varianceKobo: '0',
    });
    expect(
      await rows('SELECT id FROM fuel_sales WHERE tenant_id = $1 AND method = $2', [
        world.tenantId,
        'transfer',
      ]),
    ).toEqual([]);
  });

  it('SHF-17 BR-SHF-05 a correction keeps the prices the shift was sold at', async () => {
    const { shiftId } = await closedWrong();
    await price(99000, at(55));
    await reopen(owner, shiftId);
    await correct(owner, shiftId, correction('10497500'));
    expect((await read<ShiftDay>(await report(owner, shiftId))).shifts[0]).toMatchObject({
      nozzles: [{ prices: [{ priceKobo: '95000' }] }, { prices: [{ priceKobo: '95000' }] }],
    });
  });

  it('SHF-17 BR-SHF-03 an opening meter can be corrected; a later shift keeps its own', async () => {
    const { shiftId } = await closedWrong();
    const later = await put('shifts', 52, {
      attendant_id: world.attendant.userId,
      mode: 'totals',
      nozzles: JSON.stringify([
        { nozzle_id: nozzleA, opening_meter: '1100.50', previous_meter: '1100.50' },
      ]),
    });
    expect(later).toMatchObject({ status: 'applied' });
    await reopen(owner, shiftId);
    const nozzles = [
      { nozzleId: nozzleA, openingMeter: '1010.50', closingMeter: '1090.50' },
      { nozzleId: nozzleB, openingMeter: '2000', closingMeter: '2030' },
    ];
    expect((await correct(owner, shiftId, correction('0', { nozzles }))).status).toBe(204);
    expect(await meterA()).toBe('1100.50');
    expect(await rows('SELECT meter_reading FROM nozzles WHERE id = $1', [nozzleB])).toEqual([
      { meter_reading: '2030.00' },
    ]);
    const { shifts } = await read<ShiftDay>(await report(owner, shiftId));
    const corrected = shifts.find((shift) => shift.shiftId === shiftId)!;
    expect(corrected).toMatchObject({
      nozzles: [{ openingMeter: '1010.50', soldMilli: '80000' }, {}],
      earlier: [{ nozzles: [{ openingMeter: '1000.50', soldMilli: '100000' }, {}] }],
    });
  });

  it('SHF-17 SHF-09 refuses a correction with a lower closing meter, or without every nozzle once', async () => {
    const { shiftId } = await closedWrong();
    await reopen(owner, shiftId);
    const a = { nozzleId: nozzleA, openingMeter: '1000.50', closingMeter: '1090.50' };
    const b = { nozzleId: nozzleB, openingMeter: '2000', closingMeter: '2020.50' };
    const refusal = async (nozzles: object[]) =>
      code(await correct(owner, shiftId, correction('0', { nozzles })));
    expect(await refusal([a, { ...b, closingMeter: '1999' }])).toEqual({
      status: 400,
      code: 'METER_WENT_DOWN',
    });
    expect((await refusal([a])).code).toBe('CLOSING_METER_MISSING');
    expect((await refusal([a, b, b])).status).toBe(400);
    expect((await refusal([])).status).toBe(400);
    expect(await status(shiftId)).toBe('reopened');
  });

  it('NFR-14 BR-SHF-12 a reopening cannot be changed', async () => {
    const { shiftId } = await closedWrong();
    await reopen(owner, shiftId);
    for (const change of [
      `UPDATE shift_reopenings SET reason = 'x' WHERE tenant_id = $1`,
      'DELETE FROM shift_reopenings WHERE tenant_id = $1',
    ])
      await expect(rows(change)).rejects.toThrow();
  });
});
