// WET-03 to WET-06, WET-11, BR-WET-04, BR-WET-06: deliveries from the station app, through /sync/upload,
// and their costs and claims in the back office.
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { sha256 } from '@dip-ledger/db';
import { withClient } from '@dip-ledger/db/testing';
import { uuidv7 } from '@dip-ledger/domain';
import type { DeliveryList } from '@dip-ledger/contracts';
import {
  bootApp,
  createWorld,
  deviceClient,
  signIn,
  type ApiClient,
  type World,
} from '../support/world.js';
import { testNow } from '../support/clock.js';

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;
let world: World;
let owner: ApiClient;
let manager: ApiClient;
let pms: string;
let tankId: string;
let nozzleA: string;
let nozzleB: string;

const MINUTE = 60_000;
const at = (minutes: number) => new Date(testNow() - 120 * MINUTE + minutes * MINUTE);

const read = async <T>(response: Response) => (await response.json()) as T;
const rows = <T extends object>(text: string, values: unknown[] = [world.tenantId]) =>
  withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
});
afterAll(() => app?.close());

/** A tank of 33,000 L (or `capacityMilli`) whose chart is 10 L a millimetre, so 1,000 mm is 10,000 L. */
async function newTank(
  name: string,
  productId = pms,
  capacityMilli = '33000000',
  stationId = world.stationId,
) {
  const response = await owner.post(`/stations/${stationId}/tanks`, {
    name,
    productId,
    capacityMilli,
  });
  const id = (await read<{ id: string }>(response)).id;
  const chart = await owner.request('PUT', `/tanks/${id}/calibration`, {
    rows: [
      { dipMm: 0, volumeMilli: '0' },
      { dipMm: 3300, volumeMilli: '33000000' },
    ],
  });
  expect(chart.status).toBe(204);
  return id;
}

beforeEach(async () => {
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  manager = await deviceClient(baseUrl, world, world.manager);
  const { products } = await read<{ products: { id: string; presetKey: string }[] }>(
    await owner.get('/products'),
  );
  pms = products.find((product) => product.presetKey === 'PMS')!.id;
  tankId = await newTank('Tank 1');
  const pump = await owner.post(`/stations/${world.stationId}/pumps`, {
    name: 'Pump 1',
    nozzles: [
      { name: 'A', tankId, startingMeter: '1000.50' },
      { name: 'B', tankId, startingMeter: '2000' },
    ],
  });
  expect(pump.status).toBe(201);
  const station = await read<{ pumps: { nozzles: { id: string; name: string }[] }[] }>(
    await owner.get(`/stations/${world.stationId}`),
  );
  nozzleA = station.pumps[0]!.nozzles.find((nozzle) => nozzle.name === 'A')!.id;
  nozzleB = station.pumps[0]!.nozzles.find((nozzle) => nozzle.name === 'B')!.id;
});

interface Result {
  id: string;
  status: string;
  code?: string;
  reason?: string;
}

/** Uploads one row as if the manager made it on the station's device at that minute. */
async function upload(
  table: string,
  data: object,
  minute: number,
  from = manager,
  by = world.manager.userId,
) {
  const madeAt = at(minute);
  const id = uuidv7(madeAt.getTime(), randomBytes(10));
  const response = await from.post('/sync/upload', {
    entries: [
      {
        opId: randomBytes(8).toString('hex'),
        op: 'PUT',
        table,
        id,
        data,
        createdAt: madeAt.toISOString(),
        createdBy: by,
      },
    ],
  });
  const body = await read<{ results: Omit<Result, 'id'>[] }>(response);
  return { id, ...body.results[0]! };
}

async function dip(tank: string, purpose: string, mm: number, minute: number, from = manager) {
  const saved = await upload('dips', { tank_id: tank, purpose, dip_mm: mm }, minute, from);
  expect(saved.status).toBe('applied');
  return saved.id;
}

/** A truck's delivery into one tank: dips before and after, and the upload of the delivery itself. */
async function deliver(
  options: {
    tank?: string;
    beforeMm?: number;
    afterMm?: number;
    waybillMilli?: string;
    meters?: { nozzle_id: string; before_meter: string; after_meter: string }[];
    extra?: object;
    minute?: number;
  } = {},
  from = manager,
) {
  const tank = options.tank ?? tankId;
  const minute = options.minute ?? 0;
  const before = await dip(tank, 'delivery_before', options.beforeMm ?? 1000, minute, from);
  const after = await dip(tank, 'delivery_after', options.afterMm ?? 3000, minute + 40, from);
  const meters = options.meters ?? [];
  const result = await upload(
    'deliveries',
    {
      product_id: pms,
      depot: 'Apapa',
      supplier: 'Lagos Fuels',
      waybill_no: 'WB-1001',
      truck_no: 'LAG-123-XY',
      driver_name: 'Sani',
      waybill_milli: options.waybillMilli ?? '20000000',
      discharge_started_at: at(minute + 1).toISOString(),
      discharge_ended_at: at(minute + 39).toISOString(),
      tanks: JSON.stringify([
        {
          tank_id: tank,
          before_dip_id: before,
          after_dip_id: after,
          nothing_sold: meters.length === 0,
          meters,
        },
      ]),
      ...options.extra,
    },
    minute + 41,
    from,
  );
  return { ...result, before, after };
}

const soldMeters = () => [
  { nozzle_id: nozzleA, before_meter: '1000.50', after_meter: '1100.50' },
  { nozzle_id: nozzleB, before_meter: '2000.00', after_meter: '2000.00' },
];

describe('receiving a delivery (WET-03, WET-04, WET-05, BR-WET-04)', () => {
  it('WET-03 BR-WET-04 the server works out received litres from its dips and the meters, and posts them to the tank', async () => {
    // 10,000 L before, 30,000 L after, and 100 L sold meanwhile: 20,100 L received.
    const saved = await deliver({ waybillMilli: '20100000', meters: soldMeters() });
    expect(saved).toMatchObject({ status: 'applied' });

    const [delivery] = await rows<Record<string, unknown>>(
      `SELECT waybill_milli, received_milli, short_milli, claim_note, station_id, created_by, device_id
         FROM deliveries WHERE id = $1`,
      [saved.id],
    );
    expect(delivery).toEqual({
      waybill_milli: '20100000',
      received_milli: '20100000',
      short_milli: '0',
      claim_note: null,
      station_id: world.stationId,
      created_by: world.manager.userId,
      device_id: world.device.id,
    });
    expect(
      await rows(
        `SELECT before_dip_id, after_dip_id, nothing_sold, sold_during_milli, received_milli
           FROM delivery_tanks WHERE delivery_id = $1`,
        [saved.id],
      ),
    ).toEqual([
      {
        before_dip_id: saved.before,
        after_dip_id: saved.after,
        nothing_sold: false,
        sold_during_milli: '100000',
        received_milli: '20100000',
      },
    ]);
    expect(
      await rows(
        `SELECT before_meter, after_meter FROM delivery_meter_readings
          WHERE delivery_id = $1 ORDER BY before_meter`,
        [saved.id],
      ),
    ).toEqual([
      { before_meter: '1000.50', after_meter: '1100.50' },
      { before_meter: '2000.00', after_meter: '2000.00' },
    ]);
    expect(
      await rows(
        `SELECT tank_id, entry_type, quantity_milli, source_type FROM tank_ledger WHERE source_id = $1`,
        [saved.id],
      ),
    ).toEqual([
      {
        tank_id: tankId,
        entry_type: 'delivery',
        quantity_milli: '20100000',
        source_type: 'delivery',
      },
    ]);
    expect(await rows('SELECT id FROM delivery_claims WHERE delivery_id = $1', [saved.id])).toEqual(
      [],
    );
    const [audit] = await rows<{ action: string; after: Record<string, unknown> }>(
      'SELECT action, after FROM audit_log WHERE entity_id = $1',
      [saved.id],
    );
    expect(audit).toMatchObject({
      action: 'delivery.receive',
      after: { receivedMilli: '20100000', shortMilli: '0', claimId: null },
    });
  });

  it('WET-03 a truck that discharges into two tanks is one delivery with both tanks in the ledger', async () => {
    const second = await newTank('Tank 2');
    const before1 = await dip(tankId, 'delivery_before', 1000, 0);
    const before2 = await dip(second, 'delivery_before', 500, 1);
    const after1 = await dip(tankId, 'delivery_after', 2000, 40);
    const after2 = await dip(second, 'delivery_after', 1500, 41);
    const saved = await upload(
      'deliveries',
      {
        product_id: pms,
        depot: 'Apapa',
        supplier: 'Lagos Fuels',
        waybill_no: 'WB-2',
        truck_no: 'LAG-9',
        driver_name: 'Sani',
        waybill_milli: '20000000',
        discharge_started_at: at(2).toISOString(),
        discharge_ended_at: at(39).toISOString(),
        tanks: JSON.stringify([
          {
            tank_id: tankId,
            before_dip_id: before1,
            after_dip_id: after1,
            nothing_sold: true,
            meters: [],
          },
          {
            tank_id: second,
            before_dip_id: before2,
            after_dip_id: after2,
            nothing_sold: true,
            meters: [],
          },
        ]),
      },
      42,
    );
    expect(saved).toMatchObject({ status: 'applied' });
    expect(
      await rows<{ tank_id: string; quantity_milli: string }>(
        'SELECT tank_id, quantity_milli FROM tank_ledger WHERE source_id = $1 ORDER BY tank_id',
        [saved.id],
      ),
    ).toEqual(
      [
        { tank_id: tankId, quantity_milli: '10000000' },
        { tank_id: second, quantity_milli: '10000000' },
      ].sort((a, b) => a.tank_id.localeCompare(b.tank_id)),
    );
  });

  it('WET-04 BR-WET-04 a short delivery above 0.3% needs a claim note and opens a claim; below it does not', async () => {
    // 20,100 L on the waybill, 20,000 L received: 100 L short is 0.4975%.
    const noNote = await deliver({ waybillMilli: '20100000' });
    expect(noNote).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });
    expect(noNote.reason).toContain('100.0 L short is above the tolerance');

    const withNote = await deliver({
      waybillMilli: '20100000',
      extra: { claim_note: 'Seal 2 was broken' },
      minute: 50,
    });
    expect(withNote).toMatchObject({ status: 'applied' });
    expect(
      await rows(
        `SELECT short_milli, note, station_id FROM delivery_claims WHERE delivery_id = $1`,
        [withNote.id],
      ),
    ).toEqual([{ short_milli: '100000', note: 'Seal 2 was broken', station_id: world.stationId }]);

    // 60 L short of 20,060 L is 0.299%: within the tolerance, so no claim even with a note.
    const second = await newTank('Tank 2');
    const within = await deliver({
      tank: second,
      waybillMilli: '20060000',
      extra: { claim_note: 'Not needed' },
      minute: 100,
    });
    expect(within).toMatchObject({ status: 'applied' });
    expect(
      await rows('SELECT id FROM delivery_claims WHERE delivery_id = $1', [within.id]),
    ).toEqual([]);
    const [row] = await rows<{ short_milli: string; claim_note: string | null }>(
      'SELECT short_milli, claim_note FROM deliveries WHERE id = $1',
      [within.id],
    );
    expect(row).toEqual({ short_milli: '60000', claim_note: null });
  });

  it('WET-05 fuel sold during the discharge makes room: 32,950 L after in a 33,000 L tank is accepted', async () => {
    // The CTO's case: 10,000 L before, 32,950 L after and 100 L sold meanwhile: 23,050 L received, where
    // the room before the discharge was 23,000 L. It was refused with "had room for 23,000.0 L".
    const saved = await deliver({ afterMm: 3295, waybillMilli: '23050000', meters: soldMeters() });
    expect(saved).toMatchObject({ status: 'applied' });
    const [row] = await rows<{ received_milli: string }>(
      'SELECT received_milli FROM deliveries WHERE id = $1',
      [saved.id],
    );
    expect(row).toEqual({ received_milli: '23050000' });
  });

  it('WET-05 a dip after above the capacity is refused with the room the discharge had', async () => {
    // A 32,000 L tank whose chart goes on to 33,000 L: 10,000 L before, 32,100 L after, nothing sold.
    const small = await newTank('Tank 9', pms, '32000000');
    const over = await deliver({
      tank: small,
      afterMm: 3210,
      waybillMilli: '22100000',
      meters: [],
    });
    expect(over).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });
    expect(over.reason).toBe('Tank 9 had room for 22,000.0 L; 22,100.0 L is more than that.');
    expect(await rows('SELECT id FROM deliveries WHERE id = $1', [over.id])).toEqual([]);
    expect(await rows('SELECT id FROM tank_ledger WHERE source_id = $1', [over.id])).toEqual([]);
  });

  it("BR-WET-04 a delivery is refused for wrong dips, a nozzle not read, meters going down or another product's tank", async () => {
    const used = await deliver();
    expect(used.status).toBe('applied');
    const base = {
      product_id: pms,
      depot: 'Apapa',
      supplier: 'Lagos Fuels',
      waybill_no: 'WB-3',
      truck_no: 'LAG-1',
      driver_name: 'Sani',
      waybill_milli: '20000000',
      discharge_started_at: at(60).toISOString(),
      discharge_ended_at: at(90).toISOString(),
    };
    const tank = (entry: object) =>
      JSON.stringify([{ tank_id: tankId, nothing_sold: true, meters: [], ...entry }]);
    const check = await dip(tankId, 'check', 1000, 55);
    const before = await dip(tankId, 'delivery_before', 1000, 56);
    const after = await dip(tankId, 'delivery_after', 1500, 91);
    const cases: [object, string][] = [
      // The dips of the first delivery again.
      [
        { tanks: tank({ before_dip_id: used.before, after_dip_id: used.after }) },
        'belongs to another',
      ],
      // A check dip is not a dip before the discharge.
      [
        { tanks: tank({ before_dip_id: check, after_dip_id: after }) },
        'before and after the discharge',
      ],
      // The dips the wrong way round.
      [
        { tanks: tank({ before_dip_id: after, after_dip_id: before }) },
        'before and after the discharge',
      ],
      // Only nozzle A read, though B draws from the tank too.
      [
        {
          tanks: tank({
            before_dip_id: before,
            after_dip_id: after,
            nothing_sold: false,
            meters: [soldMeters()[0]],
          }),
        },
        'Read every nozzle of Tank 1',
      ],
      // A meter that went down.
      [
        {
          tanks: tank({
            before_dip_id: before,
            after_dip_id: after,
            nothing_sold: false,
            meters: [
              { nozzle_id: nozzleA, before_meter: '1100.00', after_meter: '1000.50' },
              soldMeters()[1],
            ],
          }),
        },
        'reads less after the discharge',
      ],
    ];
    for (const [data, reason] of cases) {
      const result = await upload('deliveries', { ...base, ...data }, 92);
      expect(result.status, reason).toBe('rejected');
      expect(result.reason).toContain(reason);
    }
    const { products } = await read<{ products: { id: string; presetKey: string }[] }>(
      await owner.get('/products'),
    );
    const ago = products.find((product) => product.presetKey === 'AGO')!.id;
    const agoTank = await newTank('Tank 3', ago);
    const agoBefore = await dip(agoTank, 'delivery_before', 1000, 93);
    const agoAfter = await dip(agoTank, 'delivery_after', 1500, 94);
    const wrongProduct = await upload(
      'deliveries',
      {
        ...base,
        tanks: JSON.stringify([
          {
            tank_id: agoTank,
            before_dip_id: agoBefore,
            after_dip_id: agoAfter,
            nothing_sold: true,
            meters: [],
          },
        ]),
      },
      95,
    );
    expect(wrongProduct.reason).toContain("Tank 3 doesn't hold");
  });

  it('WET-03 ROLE-02 an attendant may not receive a delivery; a storekeeper may', async () => {
    const attendant = await deviceClient(baseUrl, world, world.attendant);
    const refused = await upload(
      'deliveries',
      {
        product_id: pms,
        depot: 'A',
        supplier: 'B',
        waybill_no: 'C',
        truck_no: 'D',
        driver_name: 'E',
        waybill_milli: '1000',
        discharge_started_at: at(0).toISOString(),
        discharge_ended_at: at(1).toISOString(),
        tanks: '[]',
      },
      2,
      attendant,
      world.attendant.userId,
    );
    expect(refused).toMatchObject({ status: 'rejected', code: 'PERMISSION_DENIED' });

    await rows(`UPDATE role_assignments SET role = 'storekeeper' WHERE id = $1`, [
      world.manager.assignmentIds[0],
    ]);
    const storekeeper = await deviceClient(baseUrl, world, world.manager);
    expect(await deliver({}, storekeeper)).toMatchObject({ status: 'applied' });
  });
});

describe('costs and claims in the back office (WET-04, WET-06, WET-11, BR-WET-06)', () => {
  const list = async (caller: ApiClient, stationId = world.stationId) => {
    const day = new Date(testNow()).toISOString().slice(0, 10);
    const response = await caller.get(
      `/deliveries?stationId=${stationId}&from=2020-01-01&to=${day}`,
    );
    expect(response.status).toBe(200);
    return read<DeliveryList>(response);
  };

  it('WET-06 WET-11 BR-WET-06 a cost added later moves the average and never the litres; a delivery without one is "cost missing"', async () => {
    // 20,000 L at ₦800.00 a litre, entered while receiving.
    const first = await deliver({ extra: { product_cost_per_unit_kobo: '80000' } });
    expect(first.status).toBe('applied');
    // 10,000 L into a second tank, with no cost yet.
    const second = await deliver({
      tank: await newTank('Tank 2'),
      afterMm: 2000,
      waybillMilli: '10000000',
      minute: 60,
    });
    expect(second.status).toBe('applied');

    let body = await list(owner);
    expect(body.seesCosts).toBe(true);
    const costOf = (id: string) => body.deliveries.find((delivery) => delivery.id === id)!.cost!;
    expect(costOf(first.id)).toMatchObject({
      latest: { landedKobo: '1600000000', deliveredUnitCostMillikobo: '80000000' },
      averageAfterMillikobo: '80000000',
      costMissing: false,
    });
    expect(costOf(second.id)).toEqual({
      latest: null,
      averageAfterMillikobo: '80000000',
      costMissing: true,
    });

    // ₦860.00 a litre: (20,000 × 800 + 10,000 × 860) ÷ 30,000 = ₦820.00.
    const entered = await owner.post(`/deliveries/${second.id}/costs`, {
      productCostPerUnitKobo: '86000',
      freightKobo: '0',
      otherCostsKobo: '0',
      note: 'Invoice 77',
    });
    expect(entered.status).toBe(204);
    body = await list(owner);
    expect(costOf(second.id)).toMatchObject({
      latest: { productCostPerUnitKobo: '86000', deliveredUnitCostMillikobo: '86000000' },
      averageAfterMillikobo: '82000000',
      costMissing: false,
    });
    const item = body.deliveries.find((delivery) => delivery.id === second.id)!;
    expect(item.receivedMilli).toBe('10000000');
    expect(
      await rows('SELECT quantity_milli FROM tank_ledger WHERE source_id = $1', [second.id]),
    ).toEqual([{ quantity_milli: '10000000' }]);
    const [audit] = await rows<{ action: string; before: unknown }>(
      `SELECT action, before FROM audit_log WHERE entity_id = $1 AND action = 'delivery.cost'`,
      [second.id],
    );
    expect(audit).toEqual({ action: 'delivery.cost', before: null });
  });

  it('WET-06 ROLE-02 a manager or storekeeper sees the litres but no costs, and may not add one later', async () => {
    const saved = await deliver({ extra: { product_cost_per_unit_kobo: '80000' } });
    const web = await signIn(baseUrl, world.manager.email, world.tenantId);
    const body = await list(web);
    expect(body.seesCosts).toBe(false);
    expect(body.deliveries[0]).toMatchObject({
      id: saved.id,
      receivedMilli: '20000000',
      cost: null,
    });
    expect(
      (
        await web.post(`/deliveries/${saved.id}/costs`, {
          productCostPerUnitKobo: '1',
          freightKobo: '0',
          otherCostsKobo: '0',
        })
      ).status,
    ).toBe(403);

    await rows(`UPDATE role_assignments SET role = 'storekeeper' WHERE id = $1`, [
      world.manager.assignmentIds[0],
    ]);
    const storekeeper = await signIn(baseUrl, world.manager.email, world.tenantId);
    expect((await list(storekeeper)).deliveries[0]).toMatchObject({ cost: null });
  });

  it('WET-04 a claim is open until it is settled or written off, once, and audited', async () => {
    const saved = await deliver({
      waybillMilli: '20100000',
      extra: { claim_note: 'Seal 2 was broken' },
    });
    let body = await list(owner);
    const claim = body.deliveries[0]!.claim!;
    expect(claim).toMatchObject({ shortMilli: '100000', status: 'open' });

    const bad = await owner.post(`/deliveries/claims/${claim.id}/decision`, {
      status: 'written_off',
      amountKobo: '100',
      note: 'x',
    });
    expect(bad.status).toBe(400);
    const settled = await owner.post(`/deliveries/claims/${claim.id}/decision`, {
      status: 'settled',
      amountKobo: '8000000',
      note: 'Credit note 12',
    });
    expect(settled.status).toBe(204);
    body = await list(owner);
    expect(body.deliveries[0]!.claim).toMatchObject({
      status: 'settled',
      amountKobo: '8000000',
      decisionNote: 'Credit note 12',
    });
    const again = await owner.post(`/deliveries/claims/${claim.id}/decision`, {
      status: 'written_off',
      note: 'No',
    });
    expect(again.status).toBe(409);
    const [audit] = await rows<{ action: string; after: Record<string, unknown> }>(
      `SELECT action, after FROM audit_log WHERE entity_id = $1`,
      [claim.id],
    );
    expect(audit).toMatchObject({
      action: 'delivery.claim.decide',
      after: { status: 'settled', amountKobo: '8000000', deliveryId: saved.id },
    });
  });

  it('WET-04 a claim is written off with a note and no amount, audited', async () => {
    await deliver({ waybillMilli: '20100000', extra: { claim_note: 'Seal 2 was broken' } });
    const claim = (await list(owner)).deliveries[0]!.claim!;
    const response = await owner.post(`/deliveries/claims/${claim.id}/decision`, {
      status: 'written_off',
      note: 'Supplier refused',
    });
    expect(response.status).toBe(204);
    expect((await list(owner)).deliveries[0]!.claim).toMatchObject({
      status: 'written_off',
      amountKobo: null,
      decisionNote: 'Supplier refused',
    });
    expect(
      await rows(`SELECT action, after->>'status' AS status FROM audit_log WHERE entity_id = $1`, [
        claim.id,
      ]),
    ).toEqual([{ action: 'delivery.claim.decide', status: 'written_off' }]);
  });

  it('WET-03 keeps the depot, supplier, waybill, truck, driver, seal numbers and times', async () => {
    const [started, ended] = [at(3), at(35)];
    const saved = await deliver({
      extra: {
        seal_numbers: '1101, 1102',
        discharge_started_at: started.toISOString(),
        discharge_ended_at: ended.toISOString(),
      },
    });
    expect(saved.status).toBe('applied');
    expect((await list(owner)).deliveries).toEqual([
      expect.objectContaining({
        id: saved.id,
        depot: 'Apapa',
        supplier: 'Lagos Fuels',
        waybillNo: 'WB-1001',
        truckNo: 'LAG-123-XY',
        driverName: 'Sani',
        sealNumbers: '1101, 1102',
        waybillMilli: '20000000',
        dischargeStartedAt: started.toISOString(),
        dischargeEndedAt: ended.toISOString(),
      }),
    ]);
  });

  it('WET-03 freight and other landed costs may come with the delivery, and count in its cost', async () => {
    // 20,000 L at ₦800.00, ₦25,000 freight and ₦15,000 other: ₦16,040,000, or ₦802.00 a litre.
    await deliver({
      extra: {
        product_cost_per_unit_kobo: '80000',
        freight_kobo: '2500000',
        other_costs_kobo: '1500000',
      },
    });
    expect((await list(owner)).deliveries[0]!.cost!.latest).toMatchObject({
      productCostPerUnitKobo: '80000',
      freightKobo: '2500000',
      otherCostsKobo: '1500000',
      landedKobo: '1604000000',
      deliveredUnitCostMillikobo: '80200000',
    });
  });

  /** The manager signed in on a device of the other station, and its tank. */
  async function otherStation() {
    const deviceId = randomUUID();
    const secret = randomBytes(32).toString('base64url');
    await rows(
      'INSERT INTO devices (id, tenant_id, station_id, name, secret_hash) VALUES ($1, $2, $3, $4, $5)',
      [deviceId, world.tenantId, world.otherStationId, 'Other tablet', sha256(secret)],
    );
    await rows(
      `INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
       VALUES ($1, $2, 'station_manager', $3, now() - interval '30 days')`,
      [world.tenantId, world.manager.membershipId, world.otherStationId],
    );
    const device = { id: deviceId, secret, credential: `${world.tenantId}.${deviceId}.${secret}` };
    return {
      far: await deviceClient(baseUrl, { ...world, device }, world.manager),
      farTank: await newTank('Far tank', pms, '33000000', world.otherStationId),
    };
  }

  it('BR-WET-06 the average cost is per station: another station’s delivery does not move it', async () => {
    const { far, farTank } = await otherStation();
    // First 20,000 L at ₦900.00 there, then 20,000 L at ₦800.00 here.
    const there = await deliver(
      { tank: farTank, extra: { product_cost_per_unit_kobo: '90000' } },
      far,
    );
    expect(there.status).toBe('applied');
    const here = await deliver({ minute: 60, extra: { product_cost_per_unit_kobo: '80000' } });
    expect(here.status).toBe('applied');
    const averages = async (stationId: string) =>
      (await list(owner, stationId)).deliveries.map(({ cost }) => cost!.averageAfterMillikobo);
    expect(await averages(world.stationId)).toEqual(['80000000']);
    expect(await averages(world.otherStationId)).toEqual(['90000000']);
  });

  it('WET-13 BR-WET-06 fuel sent to another station brings its cost along: uploaded late, and typed later still', async () => {
    const { far, farTank } = await otherStation();
    const average = async () =>
      (await list(owner, world.otherStationId)).deliveries[0]!.cost!.averageAfterMillikobo;
    // 20,000 L here with no cost yet; 10,000 L of them go to the other station.
    const here = await deliver({ minute: 0 });
    const before = await dip(tankId, 'transfer_before', 3000, 42);
    const after = await dip(tankId, 'transfer_after', 2000, 44);
    const sent = await upload(
      'tank_transfers',
      {
        from_tank_id: tankId,
        to_station_id: world.otherStationId,
        to_tank_id: farTank,
        before_dip_id: before,
        after_dip_id: after,
        truck_no: 'LAG-777-KJ',
        driver_name: 'Musa',
        sent_at: at(45).toISOString(),
      },
      45,
    );
    expect(sent).toMatchObject({ status: 'applied' });
    // The other station's own 10,000 L at ₦900.00 come after the arrival, but are uploaded before it.
    const there = await deliver(
      {
        tank: farTank,
        beforeMm: 1000,
        afterMm: 2000,
        waybillMilli: '10000000',
        minute: 55,
        extra: { product_cost_per_unit_kobo: '90000' },
      },
      far,
    );
    expect(there).toMatchObject({ status: 'applied' });
    expect(await average()).toBe('90000000');
    const arrived = await upload(
      'tank_transfer_arrivals',
      {
        transfer_id: sent.id,
        before_dip_id: await dip(farTank, 'transfer_before', 0, 46, far),
        after_dip_id: await dip(farTank, 'transfer_after', 1000, 48, far),
        arrived_at: at(49).toISOString(),
      },
      49,
      far,
    );
    expect(arrived).toMatchObject({ status: 'applied' });
    // WET-11: no cost where it came from is none here either, and the margin page says so. It is not ₦0.
    expect(await average()).toBe('90000000');
    const [{ day }] = (await rows<{ day: string }>(
      'SELECT trading_day::text AS day FROM tank_transfer_arrivals WHERE id = $1',
      [arrived.id],
    )) as [{ day: string }];
    const notes = async () => {
      const response = await owner.get(
        `/reports/station-profit?stationId=${world.otherStationId}&from=${day}&to=${day}`,
      );
      return (await read<{ notes: string[] }>(response)).notes.join('\n');
    };
    expect(await notes()).toMatch(
      /Cost missing on 1 transfer of .* as the sending station had no cost for it/,
    );

    const ledger = () =>
      rows('SELECT * FROM tank_ledger WHERE tenant_id = $1 ORDER BY id', [world.tenantId]);
    const posted = await ledger();
    const typed = await owner.post(`/deliveries/${here.id}/costs`, {
      productCostPerUnitKobo: '80000',
      freightKobo: '0',
      otherCostsKobo: '0',
      note: 'Invoice 78',
    });
    expect(typed.status).toBe(204);
    // (10,000 × 800 + 10,000 × 900) ÷ 20,000 = ₦850.00, and no posted entry was touched.
    expect(await average()).toBe('85000000');
    expect(await notes()).not.toContain('sending station had no cost');
    expect(await ledger()).toEqual(posted);
  });
});
