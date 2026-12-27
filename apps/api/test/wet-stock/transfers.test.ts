// WET-13: fuel transfers between tanks, at the same station or to another of the business, from the station
// app through /sync/upload. The stock leaves the sending tank when the transfer is recorded and enters the
// receiving tank when its station records the arrival.
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { sha256 } from '@dip-ledger/db';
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
import { testNow } from '../support/clock.js';

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;
let world: World;
let owner: ApiClient;
let manager: ApiClient;
let pms: string;
let tank1: string;
let tank2: string;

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

/** A tank of 33,000 L whose chart is 10 L a millimetre, so 1,000 mm is 10,000 L. */
async function newTank(
  name: string,
  stationId = world.stationId,
  productId = pms,
  capacityMilli = '33000000',
) {
  const response = await owner.post(`/stations/${stationId}/tanks`, {
    name,
    productId,
    capacityMilli,
  });
  expect(response.status).toBe(201);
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

/** A device at the business's other station, with the owner signed in on it. */
async function otherStationDevice(): Promise<ApiClient> {
  const deviceId = randomUUID();
  const secret = `secret-${randomUUID()}`;
  await rows(
    'INSERT INTO devices (id, tenant_id, station_id, name, secret_hash) VALUES ($1, $2, $3, $4, $5)',
    [deviceId, world.tenantId, world.otherStationId, 'Other tablet', sha256(secret)],
  );
  return deviceClient(
    baseUrl,
    {
      ...world,
      device: { id: deviceId, secret, credential: `${world.tenantId}.${deviceId}.${secret}` },
    },
    world.owner,
  );
}

beforeEach(async () => {
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  manager = await deviceClient(baseUrl, world, world.manager);
  const { products } = await read<{ products: { id: string; presetKey: string }[] }>(
    await owner.get('/products'),
  );
  pms = products.find((product) => product.presetKey === 'PMS')!.id;
  tank1 = await newTank('Tank 1');
  tank2 = await newTank('Tank 2');
});

interface Result {
  id: string;
  status: string;
  code?: string;
  reason?: string;
}

/** Uploads one row as if `by` made it on that device at that minute. */
async function upload(
  table: string,
  data: object,
  minute: number,
  from = manager,
  by = world.manager.userId,
): Promise<Result> {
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

async function dip(
  tank: string,
  purpose: string,
  mm: number,
  minute: number,
  from = manager,
  by = world.manager.userId,
) {
  const saved = await upload('dips', { tank_id: tank, purpose, dip_mm: mm }, minute, from, by);
  expect(saved.status).toBe('applied');
  return saved.id;
}

/** Sends a transfer from tank 1 (or `from`) with its dips before and after. */
async function send(
  options: {
    fromTank?: string;
    toStation?: string;
    toTank?: string;
    beforeMm?: number;
    afterMm?: number;
    extra?: object;
    minute?: number;
  } = {},
) {
  const fromTank = options.fromTank ?? tank1;
  const minute = options.minute ?? 0;
  const before = await dip(fromTank, 'transfer_before', options.beforeMm ?? 1000, minute);
  const after = await dip(fromTank, 'transfer_after', options.afterMm ?? 800, minute + 20);
  const result = await upload(
    'tank_transfers',
    {
      from_tank_id: fromTank,
      to_station_id: options.toStation ?? world.stationId,
      to_tank_id: options.toTank ?? tank2,
      before_dip_id: before,
      after_dip_id: after,
      sent_at: at(minute + 21).toISOString(),
      ...options.extra,
    },
    minute + 21,
  );
  return { ...result, before, after };
}

/** Records a transfer's arrival in a tank with its dips before and after. */
async function arrive(
  transferId: string,
  tank: string,
  beforeMm: number,
  afterMm: number,
  minute: number,
  from = manager,
  by = world.manager.userId,
) {
  const before = await dip(tank, 'transfer_before', beforeMm, minute, from, by);
  const after = await dip(tank, 'transfer_after', afterMm, minute + 20, from, by);
  return upload(
    'tank_transfer_arrivals',
    {
      transfer_id: transferId,
      before_dip_id: before,
      after_dip_id: after,
      arrived_at: at(minute + 21).toISOString(),
    },
    minute + 21,
    from,
    by,
  );
}

const ledgerOf = (sourceId: string) =>
  rows(
    `SELECT tank_id, entry_type, quantity_milli, source_type FROM tank_ledger WHERE source_id = $1`,
    [sourceId],
  );

describe('transfers between tanks (WET-13)', () => {
  it('WET-13 a transfer between two tanks of the station leaves the first on sending and enters the second on arrival', async () => {
    // 10,000 L before, 8,000 L after: 2,000 L sent.
    const sent = await send();
    expect(sent).toMatchObject({ status: 'applied' });
    const [transfer] = await rows<Record<string, unknown>>(
      `SELECT station_id, from_tank_id, to_station_id, to_tank_id, product_id, before_dip_id, after_dip_id,
              sent_milli, truck_no, created_by, device_id
         FROM tank_transfers WHERE id = $1`,
      [sent.id],
    );
    expect(transfer).toEqual({
      station_id: world.stationId,
      from_tank_id: tank1,
      to_station_id: world.stationId,
      to_tank_id: tank2,
      product_id: pms,
      before_dip_id: sent.before,
      after_dip_id: sent.after,
      sent_milli: '2000000',
      truck_no: null,
      created_by: world.manager.userId,
      device_id: world.device.id,
    });
    expect(await ledgerOf(sent.id)).toEqual([
      {
        tank_id: tank1,
        entry_type: 'transfer_out',
        quantity_milli: '-2000000',
        source_type: 'transfer',
      },
    ]);

    // 5,000 L before, 7,000 L after: 2,000 L received.
    const arrived = await arrive(sent.id, tank2, 500, 700, 30);
    expect(arrived).toMatchObject({ status: 'applied' });
    expect(
      await rows('SELECT received_milli, station_id FROM tank_transfer_arrivals WHERE id = $1', [
        arrived.id,
      ]),
    ).toEqual([{ received_milli: '2000000', station_id: world.stationId }]);
    expect(await ledgerOf(arrived.id)).toEqual([
      {
        tank_id: tank2,
        entry_type: 'transfer_in',
        quantity_milli: '2000000',
        source_type: 'transfer_arrival',
      },
    ]);
    const audit = await rows<{ action: string; after: Record<string, unknown> }>(
      `SELECT action, after FROM audit_log WHERE tenant_id = $1 AND entity_id = $2`,
      [world.tenantId, sent.id],
    );
    expect(audit.map((entry) => entry.action).sort()).toEqual(['transfer.arrive', 'transfer.send']);
    expect(audit.find((entry) => entry.action === 'transfer.arrive')!.after).toMatchObject({
      sentMilli: '2000000',
      receivedMilli: '2000000',
      differenceMilli: '0',
    });
  });

  it('WET-13 a transfer to another station needs the truck and driver, and only that station records its arrival', async () => {
    const away = await newTank('Far tank', world.otherStationId);
    const noTruck = await send({ toStation: world.otherStationId, toTank: away });
    expect(noTruck).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });
    expect(noTruck.reason).toContain('truck number and the driver');

    const sent = await send({
      toStation: world.otherStationId,
      toTank: away,
      extra: { truck_no: 'LAG-777-KJ', driver_name: 'Musa' },
      minute: 40,
    });
    expect(sent).toMatchObject({ status: 'applied' });
    expect(
      await rows('SELECT truck_no, driver_name FROM tank_transfers WHERE id = $1', [sent.id]),
    ).toEqual([{ truck_no: 'LAG-777-KJ', driver_name: 'Musa' }]);

    // The sending station's device can't record the arrival: the tank isn't its own.
    const here = await arrive(sent.id, tank2, 500, 700, 70);
    expect(here).toMatchObject({ status: 'rejected', code: 'NOT_FOUND' });

    // 1,990 L arrive of the 2,000 L sent: 10 L lost on the road, kept in the audit.
    const other = await otherStationDevice();
    const arrived = await arrive(sent.id, away, 100, 299, 100, other, world.owner.userId);
    expect(arrived).toMatchObject({ status: 'applied' });
    expect(await ledgerOf(arrived.id)).toEqual([
      {
        tank_id: away,
        entry_type: 'transfer_in',
        quantity_milli: '1990000',
        source_type: 'transfer_arrival',
      },
    ]);
    const [audit] = await rows<{ after: Record<string, unknown>; station_id: string }>(
      `SELECT after, station_id FROM audit_log WHERE tenant_id = $1 AND action = 'transfer.arrive'`,
    );
    expect(audit).toMatchObject({
      station_id: world.otherStationId,
      after: { differenceMilli: '10000' },
    });

    // Once only.
    const again = await arrive(sent.id, away, 299, 300, 130, other, world.owner.userId);
    expect(again).toMatchObject({ status: 'rejected', code: 'ALREADY_RECORDED' });
  });

  it("WET-13 a transfer is refused for dips that don't go down, a used or wrong dip, or another product's tank", async () => {
    const up = await send({ beforeMm: 800, afterMm: 1000 });
    expect(up).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });
    expect(up.reason).toContain('the dip after must be lower');

    const good = await send({ minute: 30 });
    expect(good.status).toBe('applied');
    const reused = await upload(
      'tank_transfers',
      {
        from_tank_id: tank1,
        to_station_id: world.stationId,
        to_tank_id: tank2,
        before_dip_id: good.before,
        after_dip_id: good.after,
        sent_at: at(55).toISOString(),
      },
      55,
    );
    expect(reused.reason).toContain('belongs to another one');

    const opening = await dip(tank1, 'opening', 800, 60);
    const closing = await dip(tank1, 'closing', 700, 61);
    const wrongPurpose = await upload(
      'tank_transfers',
      {
        from_tank_id: tank1,
        to_station_id: world.stationId,
        to_tank_id: tank2,
        before_dip_id: opening,
        after_dip_id: closing,
        sent_at: at(62).toISOString(),
      },
      62,
    );
    expect(wrongPurpose.reason).toContain('must be taken before and after the transfer');

    const { products } = await read<{ products: { id: string; presetKey: string }[] }>(
      await owner.get('/products'),
    );
    const ago = products.find((product) => product.presetKey === 'AGO')!.id;
    const agoTank = await newTank('Tank 3', world.stationId, ago);
    const wrongProduct = await send({ toTank: agoTank, minute: 70 });
    expect(wrongProduct.reason).toContain("Tank 3 doesn't hold");

    // None of the refused ones moved stock.
    expect(
      await rows(
        `SELECT count(*)::int AS n FROM tank_ledger WHERE tenant_id = $1 AND entry_type = 'transfer_out'`,
      ),
    ).toEqual([{ n: 1 }]);
  });

  it('WET-13 WET-05 an arrival is refused when the dips go down or show more than the tank had room for', async () => {
    // A 32,500 L tank whose chart reads on to 33,000 L.
    const small = await newTank('Tank 4', world.stationId, pms, '32500000');
    const sent = await send({ toTank: small });
    const down = await arrive(sent.id, small, 700, 500, 30);
    expect(down.reason).toContain('the dip after must be higher');
    // 32,000 L before leaves room for 500 L; the dips show 1,000 L received.
    const over = await arrive(sent.id, small, 3200, 3300, 60);
    expect(over).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });
    expect(over.reason).toBe('Tank 4 had room for 500.0 L; 1,000.0 L is more than that.');
    expect(
      await rows(
        `SELECT count(*)::int AS n FROM tank_ledger WHERE tenant_id = $1 AND entry_type = 'transfer_in'`,
      ),
    ).toEqual([{ n: 0 }]);
  });

  it("WET-13 ROLE-02 an attendant may not send a transfer; another business's tank is no tank", async () => {
    const before = await dip(tank1, 'transfer_before', 1000, 0);
    const after = await dip(tank1, 'transfer_after', 800, 10);
    const data = {
      from_tank_id: tank1,
      to_station_id: world.stationId,
      to_tank_id: tank2,
      before_dip_id: before,
      after_dip_id: after,
      sent_at: at(11).toISOString(),
    };
    const attendant = await deviceClient(baseUrl, world, world.attendant);
    const refused = await upload('tank_transfers', data, 11, attendant, world.attendant.userId);
    expect(refused).toMatchObject({ status: 'rejected', code: 'PERMISSION_DENIED' });

    const stranger = await createWorld(adminUrl);
    const theirOwner = await signIn(baseUrl, stranger.owner.email, stranger.tenantId);
    const their = await read<{ products: { id: string; presetKey: string }[] }>(
      await theirOwner.get('/products'),
    );
    const theirTank = await theirOwner.post(`/stations/${stranger.stationId}/tanks`, {
      name: 'Their tank',
      productId: their.products.find((product) => product.presetKey === 'PMS')!.id,
      capacityMilli: '33000000',
    });
    expect(theirTank.status).toBe(201);
    const theirs = (await read<{ id: string }>(theirTank)).id;
    const across = await upload(
      'tank_transfers',
      {
        ...data,
        to_station_id: stranger.stationId,
        to_tank_id: theirs,
        truck_no: 'X',
        driver_name: 'Y',
      },
      12,
    );
    expect(across).toMatchObject({ status: 'rejected', code: 'NOT_FOUND' });
    expect(across.reason).not.toContain(stranger.stationId);
    expect(
      await rows('SELECT count(*)::int AS n FROM tank_transfers WHERE tenant_id = $1'),
    ).toEqual([{ n: 0 }]);
  });

  it("WET-13 DEV-08 a sending device reads the other stations' tanks live, names only", async () => {
    const far = await newTank('Far tank', world.otherStationId);
    const gone = await newTank('Old tank', world.otherStationId);
    await rows('UPDATE tanks SET archived_at = now() WHERE id = $1', [gone]);
    const answer = await manager.get(`/transfers/targets?stationId=${world.stationId}`);
    expect(answer.status).toBe(200);
    expect(await read(answer)).toEqual({
      targets: [
        {
          tankId: far,
          tankName: 'Far tank',
          stationId: world.otherStationId,
          stationName: 'Other',
          productId: pms,
        },
      ],
    });

    // Only for a station where the caller receives stock.
    const attendant = await deviceClient(baseUrl, world, world.attendant);
    expect((await attendant.get(`/transfers/targets?stationId=${world.stationId}`)).status).toBe(
      403,
    );
    expect((await manager.get(`/transfers/targets?stationId=${world.otherStationId}`)).status).toBe(
      404,
    );
  });
});
