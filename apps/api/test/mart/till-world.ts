// POS-01 to POS-14: a business with a mart till, for the till's upload tests. The attendant also sells at
// the till here (ROLE-02: roles add up). Each test gets a new business.
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, expect, inject } from 'vitest';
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

export { deviceClient, type ApiClient, type Person };

/** What each test works with; set again before each one. */
export interface TillWorld {
  app: INestApplication;
  baseUrl: string;
  world: World;
  owner: ApiClient;
  cashier: ApiClient;
  water: string;
  bread: string;
  crate: string;
  stationCode: string;
  deviceCode: number;
}

let app: INestApplication;
let adminUrl: string;
const state = {} as TillWorld;

const MINUTE = 60_000;
const start = Date.now() - 60 * MINUTE;
export const at = (minutes: number) => new Date(start + minutes * MINUTE);

export const read = async <T>(response: Response) => (await response.json()) as T;
export const rows = <T extends object>(text: string, values: unknown[] = [state.world.tenantId]) =>
  withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);
async function made(path: string, body: object) {
  const response = await state.owner.post(path, body);
  if (response.status !== 201) throw new Error(`${response.status} ${await response.text()}`);
  return (await read<{ id: string }>(response)).id;
}

/**
 * Boots the API once for the file and makes a new business before each test. With `martCashier: false`
 * the attendant is only a pump attendant (POS-12).
 */
export function tillWorld({ martCashier = true } = {}): TillWorld {
  beforeAll(async () => {
    let baseUrl: string;
    ({ app, baseUrl } = await bootApp());
    state.app = app;
    state.baseUrl = baseUrl;
    adminUrl = inject('testDatabase').adminUrl;
  });
  afterAll(() => app?.close());

  beforeEach(async () => {
    const world = await createWorld(adminUrl);
    state.world = world;
    state.owner = await signIn(state.baseUrl, world.owner.email, world.tenantId);
    if (martCashier)
      await rows(
        `INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
         VALUES ($1, $2, 'mart_cashier', $3, now() - interval '30 days')`,
        [world.tenantId, world.attendant.membershipId, world.stationId],
      );
    state.cashier = await deviceClient(state.baseUrl, world, world.attendant);
    state.water = await made('/catalogue', {
      name: 'Eva water 75cl',
      unit: 'bottle',
      barcodes: ['6151100000011'],
      packs: [{ name: 'Pack of 12', factorMilli: '12000' }],
      vatStatus: 'standard',
    });
    state.bread = await made('/catalogue', {
      name: 'Agege bread',
      unit: 'loaf',
      vatStatus: 'zero_rated',
    });
    state.crate = (
      await rows<{ id: string }>('SELECT id FROM product_units WHERE product_id = $1', [
        state.water,
      ])
    )[0]!.id;
    await rows(
      `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
       VALUES ($1, $2, 107500, $4, $5), ($1, $3, 120000, $4, $5)`,
      [world.tenantId, state.water, state.bread, new Date(start - 86_400_000), world.owner.userId],
    );
    const [codes] = await rows<{ station: string; device: number }>(
      `SELECT s.code AS station, d.code AS device FROM devices d JOIN stations s ON s.id = d.station_id
        WHERE d.id = $1`,
      [world.device.id],
    );
    state.stationCode = codes!.station;
    state.deviceCode = codes!.device;
  });
  return state;
}

export interface Result {
  status: string;
  code?: string;
  reason?: string;
}
/** Uploads one record as if `person` made it on the device at that minute. Gives its id and outcome. */
export async function put(
  table: string,
  minute: number,
  data: object,
  person: Person = state.world.attendant,
  from = state.cashier,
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
  const body = await read<{ results: Result[] }>(response);
  return { id, ...body.results[0]! };
}

export const openTill = async (minute = 0, float = '500000') => {
  const till = await put('till_sessions', minute, {
    cashier_id: state.world.attendant.userId,
    opening_float_kobo: float,
  });
  expect(till).toMatchObject({ status: 'applied' });
  return till.id;
};

export const line = (productId: string, quantity: string, price: string, more: object = {}) => ({
  id: randomUUID(),
  product_id: productId,
  unit_id: null,
  quantity_milli: quantity,
  unit_price_kobo: price,
  price_source: 'retail',
  line_discount_kobo: '0',
  ...more,
});
export const cash = (amount: string, tendered = amount) => ({
  id: randomUUID(),
  method: 'cash',
  amount_kobo: amount,
  tendered_kobo: tendered,
  reference: null,
});
export const sale = (
  tillId: string,
  seq: number,
  lines: object[],
  payments: object[],
  total: string,
  more: object = {},
) => ({
  till_session_id: tillId,
  receipt_no: `${state.stationCode}-${state.deviceCode}-${seq}`,
  receipt_seq: seq,
  sale_discount_kobo: '0',
  total_kobo: total,
  lines: JSON.stringify(lines),
  payments: JSON.stringify(payments),
  ...more,
});
