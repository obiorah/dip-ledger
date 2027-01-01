// SHF-01 to SHF-06, SET-04, SET-06, BR-SHF-01, BR-SHF-03: shifts, sales and voids uploaded by a device.
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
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

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;
let world: World;
let owner: ApiClient;
let attendant: ApiClient;
let tankId: string;
let pumpId: string;
let nozzleA: string;
let nozzleB: string;

const MINUTE = 60_000;
const start = Date.now() - 60 * MINUTE;
const at = (minutes: number) => new Date(start + minutes * MINUTE);

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
});
afterAll(() => app?.close());

beforeEach(async () => {
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  attendant = await deviceClient(baseUrl, world, world.attendant);
  const { products } = await read<{ products: { id: string; presetKey: string }[] }>(
    await owner.get('/products'),
  );
  const pms = products.find((product) => product.presetKey === 'PMS')!.id;
  tankId = await made(`/stations/${world.stationId}/tanks`, {
    name: 'Tank 1',
    productId: pms,
    capacityMilli: '33000000',
  });
  pumpId = await made(`/stations/${world.stationId}/pumps`, {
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
  // PMS at ₦950 since yesterday, and ₦960 from ten minutes into the test's hour.
  await rows(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
     VALUES ($1, $2, 95000, $3, $5), ($1, $2, 96000, $4, $5) RETURNING id`,
    [world.tenantId, pms, new Date(start - 86_400_000), at(10), world.owner.userId],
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

interface Result {
  status: string;
  code?: string;
  reason?: string;
}
/** Uploads one record as if `person` made it on the device at that minute. Gives its id and outcome. */
async function put(
  table: string,
  minute: number,
  data: object,
  person: Person = world.attendant,
  from = attendant,
  op = 'PUT',
) {
  const id = uuidv7(at(minute).getTime(), randomBytes(10));
  const response = await from.post('/sync/upload', {
    entries: [
      {
        opId: randomBytes(8).toString('hex'),
        op,
        table,
        id,
        data,
        createdAt: at(minute).toISOString(),
        createdBy: person.userId,
      },
    ],
  });
  const body = await read<{ results: Result[] }>(response);
  return { id, ...body.results[0]! };
}

const nozzle = (id: string, opening: string, previous = opening, more: object = {}) => ({
  nozzle_id: id,
  opening_meter: opening,
  previous_meter: previous,
  ...more,
});
const opening = (
  nozzles: object[],
  person: Person = world.attendant,
  mode = 'per_transaction',
) => ({
  attendant_id: person.userId,
  mode,
  nozzles: JSON.stringify(nozzles),
});
const openA = async (minute = 0) => {
  const shift = await put('shifts', minute, opening([nozzle(nozzleA, '1000.50')]));
  expect(shift).toMatchObject({ status: 'applied' });
  return shift.id;
};
const tenLitres = (shiftId: string, more: object = {}) => ({
  shift_id: shiftId,
  nozzle_id: nozzleA,
  entered_as: 'litres',
  quantity_milli: '10000',
  unit_price_kobo: '95000',
  amount_kobo: '950000',
  method: 'cash',
  ...more,
});

describe('opening a shift', () => {
  it('SHF-01 opens an attendant’s own shift with its nozzles, trading day and audit entry', async () => {
    const id = await openA();
    const [shift] = await rows<Record<string, unknown>>(
      'SELECT *, trading_day::text AS day FROM shifts WHERE tenant_id = $1',
    );
    expect(shift).toMatchObject({
      id,
      attendant_id: world.attendant.userId,
      created_by: world.attendant.userId,
      device_id: world.device.id,
      status: 'open',
      mode: 'per_transaction',
      opened_at: at(0),
    });
    // BR-NUM-04: the day starts at 06:00 in Lagos, 05:00 UTC.
    expect(shift!.day).toBe(new Date(at(0).getTime() - 5 * 60 * MINUTE).toISOString().slice(0, 10));
    expect(
      await rows(
        'SELECT opening_meter, previous_meter, tank_id, released_at FROM shift_nozzles WHERE tenant_id = $1',
      ),
    ).toEqual([
      { opening_meter: '1000.50', previous_meter: '1000.50', tank_id: tankId, released_at: null },
    ]);
    const audit = await rows<{ after: object }>(
      `SELECT after FROM audit_log WHERE tenant_id = $1 AND action = 'shift.open'`,
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]!.after).toMatchObject({ attendantId: world.attendant.userId });
  });

  it('SHF-01 ROLE-02 a manager opens for an attendant; an attendant opens only their own', async () => {
    expect(
      await put('shifts', 0, opening([nozzle(nozzleA, '1000.50')], world.manager)),
    ).toMatchObject({ status: 'rejected', code: 'PERMISSION_DENIED' });
    const manager = await deviceClient(baseUrl, world, world.manager);
    expect(
      await put('shifts', 0, opening([nozzle(nozzleA, '1000.50')]), world.manager, manager),
    ).toMatchObject({ status: 'applied' });
    const stranger = { ...world.attendant, userId: '00000000-0000-4000-8000-000000000001' };
    expect(
      await put('shifts', 0, opening([nozzle(nozzleB, '2000')], stranger), world.manager, manager),
    ).toMatchObject({ status: 'rejected', code: 'NOT_AN_ATTENDANT' });
  });

  it('SHF-15 the shift keeps the name and role of whoever works it, set by the server (ADR 0007)', async () => {
    const attendantShift = await openA();
    const manager = await deviceClient(baseUrl, world, world.manager);
    const own = await put(
      'shifts',
      1,
      opening([nozzle(nozzleB, '2000')], world.manager),
      world.manager,
      manager,
    );
    expect(own).toMatchObject({ status: 'applied' });
    const named = await rows(
      'SELECT id, attendant_name, attendant_role FROM shifts WHERE tenant_id = $1 ORDER BY opened_at',
    );
    expect(named).toEqual([
      {
        id: attendantShift,
        attendant_name: world.attendant.name,
        attendant_role: 'pump_attendant',
      },
      { id: own.id, attendant_name: world.manager.name, attendant_role: 'station_manager' },
    ]);
  });

  it('BR-SHF-01 a nozzle is in one open shift at a time, and a refused shift leaves nothing behind', async () => {
    await openA();
    const manager = await deviceClient(baseUrl, world, world.manager);
    expect(
      await put(
        'shifts',
        5,
        opening([nozzle(nozzleB, '2000'), nozzle(nozzleA, '1000.50')], world.manager),
        world.manager,
        manager,
      ),
    ).toMatchObject({ status: 'rejected', code: 'NOZZLE_IN_USE' });
    expect(await rows('SELECT id FROM shifts WHERE tenant_id = $1')).toHaveLength(1);
    expect(await rows('SELECT id FROM shift_nozzles WHERE tenant_id = $1')).toHaveLength(1);
  });

  it('BR-SHF-01 a shift belongs to one station: a nozzle of another station is refused', async () => {
    const { products } = await read<{ products: { id: string; presetKey: string }[] }>(
      await owner.get('/products'),
    );
    const farTank = await made(`/stations/${world.otherStationId}/tanks`, {
      name: 'Far tank',
      productId: products.find((product) => product.presetKey === 'PMS')!.id,
      capacityMilli: '33000000',
    });
    await made(`/stations/${world.otherStationId}/pumps`, {
      name: 'Far pump',
      nozzles: [{ name: 'A', tankId: farTank, startingMeter: '500' }],
    });
    const other = await read<{ pumps: { nozzles: { id: string }[] }[] }>(
      await owner.get(`/stations/${world.otherStationId}`),
    );
    const farNozzle = other.pumps[0]!.nozzles[0]!.id;
    expect(
      await put('shifts', 0, opening([nozzle(nozzleA, '1000.50'), nozzle(farNozzle, '500')])),
    ).toMatchObject({ status: 'rejected', code: 'NOT_FOUND' });
    expect(await rows('SELECT id FROM shifts WHERE tenant_id = $1')).toEqual([]);
  });

  it('BR-SHF-03 an opening meter other than the one shown needs a reason, and moves the nozzle', async () => {
    const other = (more: object) => opening([nozzle(nozzleA, '1010.25', '1000.50', more)]);
    expect(await put('shifts', 0, other({}))).toMatchObject({
      status: 'rejected',
      code: 'METER_REASON_REQUIRED',
    });
    expect(
      await put('shifts', 0, other({ reason: 'last_reading_wrong', note: 'Read twice' })),
    ).toMatchObject({ status: 'applied' });
    expect(
      await rows(
        'SELECT opening_meter, previous_meter, mismatch_reason, mismatch_note FROM shift_nozzles WHERE tenant_id = $1',
      ),
    ).toEqual([
      {
        opening_meter: '1010.25',
        previous_meter: '1000.50',
        mismatch_reason: 'last_reading_wrong',
        mismatch_note: 'Read twice',
      },
    ]);
    expect(await rows('SELECT meter_reading FROM nozzles WHERE id = $1', [nozzleA])).toEqual([
      { meter_reading: '1010.25' },
    ]);
  });

  it('BR-SHF-03 SHF-06 "other" needs a typed reason, at opening and on a void (ADR 0007)', async () => {
    const other = (more: object) => opening([nozzle(nozzleA, '1010.25', '1000.50', more)]);
    expect(await put('shifts', 0, other({ reason: 'other' }))).toMatchObject({
      status: 'rejected',
      code: 'INVALID_RECORD',
    });
    expect(await put('shifts', 0, other({ reason: 'other', note: '  ' }))).toMatchObject({
      status: 'rejected',
      code: 'INVALID_RECORD',
    });
    const shift = await put('shifts', 0, other({ reason: 'other', note: 'Meter replaced' }));
    expect(shift).toMatchObject({ status: 'applied' });
    const sale = await put('fuel_sales', 1, tenLitres(shift.id));
    expect(await put('fuel_sale_voids', 2, { sale_id: sale.id, reason: 'other' })).toMatchObject({
      status: 'rejected',
      code: 'INVALID_RECORD',
    });
    expect(
      await put('fuel_sale_voids', 2, { sale_id: sale.id, reason: 'other', note: 'Test sale' }),
    ).toMatchObject({ status: 'applied' });
  });

  it('SHF-01 refuses a shift on a product with no price, and says to ask a manager', async () => {
    // Two days before the test's hour, before PMS had any price.
    expect(await put('shifts', -2 * 24 * 60, opening([nozzle(nozzleA, '1000.50')]))).toMatchObject({
      status: 'rejected',
      code: 'NO_PRICE',
      reason: 'Pump 1 A has no price yet. Ask a manager to set the price.',
    });
  });

  it('BR-SHF-03 a device that showed an old reading still opens, and the mismatch stays visible', async () => {
    expect(await put('shifts', 0, opening([nozzle(nozzleA, '990', '990.00')]))).toMatchObject({
      status: 'applied',
    });
    expect(
      await rows(
        'SELECT opening_meter, previous_meter, mismatch_reason FROM shift_nozzles WHERE tenant_id = $1',
      ),
    ).toEqual([{ opening_meter: '990.00', previous_meter: '1000.50', mismatch_reason: null }]);
  });

  it('SET-06 a nozzle of a pump out of service cannot be opened', async () => {
    await rows(
      'UPDATE pumps SET out_of_service_at = $2, out_of_service_reason = $3 WHERE id = $1',
      [pumpId, at(-5), 'Leaking'],
    );
    expect(await put('shifts', 0, opening([nozzle(nozzleA, '1000.50')]))).toMatchObject({
      status: 'rejected',
      code: 'OUT_OF_SERVICE',
    });
  });

  it('SET-14 an archived nozzle, and the nozzles of an archived pump, cannot be opened', async () => {
    const open = (minute: number, id: string, meter: string) =>
      put('shifts', minute, opening([nozzle(id, meter)]));
    const gone = { status: 'rejected', code: 'NOT_FOUND' };
    expect((await owner.patch(`/nozzles/${nozzleA}`, { archived: true })).ok).toBe(true);
    expect(await open(0, nozzleA, '1000.50')).toMatchObject(gone);
    expect((await owner.patch(`/pumps/${pumpId}`, { archived: true })).ok).toBe(true);
    expect(await open(1, nozzleB, '2000')).toMatchObject(gone);
    // Brought back, it is offered again: only the archiving kept it out.
    expect((await owner.patch(`/pumps/${pumpId}`, { archived: false })).ok).toBe(true);
    expect(await open(2, nozzleB, '2000')).toMatchObject({ status: 'applied' });
  });

  it('SHF-01 refuses a shift without nozzles, with one twice, or changed after it is opened', async () => {
    for (const nozzles of [[], [nozzle(nozzleA, '1000.50'), nozzle(nozzleA, '1000.50')]])
      expect(await put('shifts', 0, opening(nozzles))).toMatchObject({
        status: 'rejected',
        code: 'INVALID_RECORD',
      });
    expect(
      await put('shifts', 1, { mode: 'totals' }, world.attendant, attendant, 'PATCH'),
    ).toMatchObject({ status: 'rejected', code: 'INVALID_OPERATION' });
  });

  it('SHF-01 refuses a shift with a nozzle whose opening meter is missing or blank', async () => {
    const without = { nozzle_id: nozzleA, previous_meter: '1000.50' };
    for (const bad of [without, { ...without, opening_meter: '' }])
      expect(await put('shifts', 0, opening([nozzle(nozzleB, '2000'), bad]))).toMatchObject({
        status: 'rejected',
        code: 'INVALID_RECORD',
      });
    expect(await rows('SELECT id FROM shifts WHERE tenant_id = $1')).toEqual([]);
  });

  it('SET-04 a nozzle in an open shift keeps its tank and stays in use', async () => {
    const second = await made(`/stations/${world.stationId}/tanks`, {
      name: 'Tank 2',
      productId: (
        await rows<{ product_id: string }>('SELECT product_id FROM tanks WHERE id = $1', [tankId])
      )[0]!.product_id,
      capacityMilli: '33000000',
    });
    await openA();
    const refused = async (path: string, body: object) => {
      const response = await owner.patch(path, body);
      return { status: response.status, ...(await read<{ code: string }>(response)) };
    };
    const inShift = { status: 409, code: 'IN_OPEN_SHIFT' };
    expect(await refused(`/nozzles/${nozzleA}`, { tankId: second })).toMatchObject(inShift);
    expect(await refused(`/nozzles/${nozzleA}`, { archived: true })).toMatchObject(inShift);
    expect(await refused(`/pumps/${pumpId}`, { archived: true })).toMatchObject(inShift);
    expect((await owner.patch(`/nozzles/${nozzleA}`, { name: 'A1' })).ok).toBe(true);
    expect((await owner.patch(`/nozzles/${nozzleB}`, { tankId: second })).ok).toBe(true);
  });

  it('BR-SHF-11 a station is set to totals mode, and a shift opened so takes no single sales', async () => {
    const response = await owner.patch(`/stations/${world.stationId}`, { recordingMode: 'totals' });
    expect(response.ok).toBe(true);
    expect(
      (await read<{ station: object }>(await owner.get(`/stations/${world.stationId}`))).station,
    ).toMatchObject({ recordingMode: 'totals' });
    const shift = await put(
      'shifts',
      0,
      opening([nozzle(nozzleA, '1000.50')], world.attendant, 'totals'),
    );
    expect(await put('fuel_sales', 1, tenLitres(shift.id))).toMatchObject({
      status: 'rejected',
      code: 'TOTALS_MODE',
    });
  });
  it('BR-SHF-11 Q4 a shift already open keeps its mode when the owner changes the station', async () => {
    const shift = await openA();
    expect(
      (await owner.patch(`/stations/${world.stationId}`, { recordingMode: 'totals' })).ok,
    ).toBe(true);
    // The open shift still rings up sales; only the next one opened records totals.
    expect(await put('fuel_sales', 1, tenLitres(shift))).toMatchObject({ status: 'applied' });
    expect(
      await rows(`SELECT mode FROM shifts WHERE tenant_id = $1 AND id = $2`, [
        world.tenantId,
        shift,
      ]),
    ).toEqual([{ mode: 'per_transaction' }]);
  });
});

describe('fuel sales', () => {
  it('SHF-03 SHF-04 records litres and naira sales as charged, with an optional reference', async () => {
    const shift = await openA();
    expect(await put('fuel_sales', 1, tenLitres(shift))).toMatchObject({ status: 'applied' });
    // ₦5,000 at ₦950 is 5.263 L.
    expect(
      await put(
        'fuel_sales',
        2,
        tenLitres(shift, {
          entered_as: 'naira',
          amount_kobo: '500000',
          quantity_milli: '5263',
          method: 'transfer',
          reference: 'TRF 88',
        }),
      ),
    ).toMatchObject({ status: 'applied' });
    expect(
      await rows(
        `SELECT quantity_milli, amount_kobo, price_in_force_kobo, method, reference, out_of_service
           FROM fuel_sales WHERE tenant_id = $1 ORDER BY sold_at`,
      ),
    ).toEqual([
      {
        quantity_milli: '10000',
        amount_kobo: '950000',
        price_in_force_kobo: '95000',
        method: 'cash',
        reference: null,
        out_of_service: false,
      },
      {
        quantity_milli: '5263',
        amount_kobo: '500000',
        price_in_force_kobo: '95000',
        method: 'transfer',
        reference: 'TRF 88',
        out_of_service: false,
      },
    ]);
  });

  it('NFR-03 SHF-05 refuses a sale whose figures do not match its price, and the account method', async () => {
    const shift = await openA();
    for (const wrong of [
      { amount_kobo: '950001' },
      { entered_as: 'naira', quantity_milli: '10001' },
      { method: 'account' },
      { quantity_milli: '0', amount_kobo: '0' },
    ])
      expect(await put('fuel_sales', 1, tenLitres(shift, wrong))).toMatchObject({
        status: 'rejected',
        code: 'INVALID_RECORD',
      });
  });

  it('SHF-03 a sale at a price the device had not heard had changed is kept, with the right price beside it', async () => {
    const shift = await openA();
    expect(await put('fuel_sales', 20, tenLitres(shift))).toMatchObject({ status: 'applied' });
    expect(
      await rows(
        'SELECT unit_price_kobo, price_in_force_kobo, amount_kobo FROM fuel_sales WHERE tenant_id = $1',
      ),
    ).toEqual([{ unit_price_kobo: '95000', price_in_force_kobo: '96000', amount_kobo: '950000' }]);
  });

  it('SHF-02 an attendant sells only on the nozzles of their own shift', async () => {
    const manager = await deviceClient(baseUrl, world, world.manager);
    const theirs = await put(
      'shifts',
      0,
      opening([nozzle(nozzleB, '2000')], world.manager),
      world.manager,
      manager,
    );
    expect(await put('fuel_sales', 1, tenLitres(theirs.id, { nozzle_id: nozzleB }))).toMatchObject({
      status: 'rejected',
      code: 'PERMISSION_DENIED',
    });
    const shift = await openA();
    expect(await put('fuel_sales', 1, tenLitres(shift, { nozzle_id: nozzleB }))).toMatchObject({
      status: 'rejected',
      code: 'NOT_FOUND',
    });
  });

  it('SET-06 a sale on a pump out of service is kept and marked', async () => {
    const shift = await openA();
    await rows(
      'UPDATE pumps SET out_of_service_at = $2, out_of_service_reason = $3 WHERE id = $1',
      [pumpId, at(5), 'Leaking'],
    );
    await put('fuel_sales', 4, tenLitres(shift));
    await put('fuel_sales', 6, tenLitres(shift));
    expect(
      await rows('SELECT out_of_service FROM fuel_sales WHERE tenant_id = $1 ORDER BY sold_at'),
    ).toEqual([{ out_of_service: false }, { out_of_service: true }]);
  });
});

describe('voids', () => {
  const voiding = (saleId: string, more: object = {}) => ({
    sale_id: saleId,
    reason: 'wrong_amount',
    ...more,
  });

  it('SHF-06 PLT-11 the attendant voids within 2 minutes, with a reason and an audit entry', async () => {
    const sale = await put('fuel_sales', 1, tenLitres(await openA()));
    expect(await put('fuel_sale_voids', 3, { sale_id: sale.id })).toMatchObject({
      status: 'rejected',
      code: 'INVALID_RECORD',
    });
    expect(
      await put('fuel_sale_voids', 3, voiding(sale.id, { note: 'Typed 10 for 1' })),
    ).toMatchObject({ status: 'applied' });
    expect(
      await rows(
        'SELECT reason, note, created_by, approved_by FROM fuel_sale_voids WHERE tenant_id = $1',
      ),
    ).toEqual([
      {
        reason: 'wrong_amount',
        note: 'Typed 10 for 1',
        created_by: world.attendant.userId,
        approved_by: null,
      },
    ]);
    expect(
      await rows(
        `SELECT reason, before FROM audit_log WHERE tenant_id = $1 AND action = 'fuel_sale.void'`,
      ),
    ).toMatchObject([
      { reason: 'wrong_amount: Typed 10 for 1', before: { amountKobo: '950000', method: 'cash' } },
    ]);
    expect(await put('fuel_sale_voids', 3, voiding(sale.id))).toMatchObject({
      status: 'rejected',
      code: 'ALREADY_VOIDED',
    });
  });

  it('SHF-06 after 2 minutes it needs a manager of the station who uses this device', async () => {
    const sale = await put('fuel_sales', 1, tenLitres(await openA()));
    expect(await put('fuel_sale_voids', 3.01, voiding(sale.id))).toMatchObject({
      status: 'rejected',
      code: 'MANAGER_PIN_REQUIRED',
    });
    const approvedBy = (person: Person) => voiding(sale.id, { approved_by: person.userId });
    const refused = { status: 'rejected', code: 'NOT_A_MANAGER' };
    expect(await put('fuel_sale_voids', 4, approvedBy(world.attendant))).toMatchObject(refused);
    // The manager has not used this device yet.
    expect(await put('fuel_sale_voids', 4, approvedBy(world.manager))).toMatchObject(refused);
    await deviceClient(baseUrl, world, world.manager);
    expect(await put('fuel_sale_voids', 4, approvedBy(world.manager))).toMatchObject({
      status: 'applied',
    });
    expect(await rows('SELECT approved_by FROM fuel_sale_voids WHERE tenant_id = $1')).toEqual([
      { approved_by: world.manager.userId },
    ]);
  });

  it('SHF-06 a manager who is signed in voids at any time, as the approver', async () => {
    const sale = await put('fuel_sales', 1, tenLitres(await openA()));
    const manager = await deviceClient(baseUrl, world, world.manager);
    expect(
      await put('fuel_sale_voids', 30, voiding(sale.id), world.manager, manager),
    ).toMatchObject({ status: 'applied' });
    expect(
      await rows('SELECT created_by, approved_by FROM fuel_sale_voids WHERE tenant_id = $1'),
    ).toEqual([{ created_by: world.manager.userId, approved_by: world.manager.userId }]);
  });
});

it('SHF-01 devices are given the names of the station’s active attendants', async () => {
  const names = () =>
    rows('SELECT station_id, user_id, name FROM station_attendants WHERE tenant_id = $1');
  const attendantRow = {
    station_id: world.stationId,
    user_id: world.attendant.userId,
    name: world.attendant.name,
  };
  expect(await names()).toEqual([attendantRow]);
  const set = (deactivated: string) =>
    rows(`UPDATE memberships SET deactivated_at = ${deactivated} WHERE id = $1`, [
      world.attendant.membershipId,
    ]);
  await set('now()');
  expect(await names()).toEqual([]);
  await set('NULL');
  expect(await names()).toEqual([attendantRow]);
  await rows('UPDATE role_assignments SET revoked_at = now() WHERE id = $1', [
    world.attendant.assignmentIds[0],
  ]);
  expect(await names()).toEqual([]);
});
