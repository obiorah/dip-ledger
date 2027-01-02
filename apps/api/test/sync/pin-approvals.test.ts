// SHF-06, POS-06, POS-09, ROLE-03, NOT-02: what a manager approved with their PIN on a phone. The record counts, the
// manager named sees it on their own list, and may say that it was not them.
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vitest';
import type {
  NotificationInbox,
  PinApprovalItem,
  SyncAttentionItem,
  SyncUploadResult,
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

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;
let world: World;
let owner: ApiClient;
let manager: ApiClient;
let phone: ApiClient;
let nozzleId: string;
let shiftId: string;

const MINUTE = 60_000;
const start = Date.now() - 60 * MINUTE;

const rows = <T extends object>(text: string, values: unknown[] = [world.tenantId]) =>
  withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);
const json = async <T>(response: Response, status = 200): Promise<T> => {
  if (response.status !== status) throw new Error(`${response.status} ${await response.text()}`);
  return (await response.json()) as T;
};

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
});
afterAll(() => app?.close());

beforeEach(async () => {
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  manager = await signIn(baseUrl, world.manager.email, world.tenantId);
  phone = await deviceClient(baseUrl, world, world.attendant);
  const { products } = await json<{ products: { id: string; presetKey: string }[] }>(
    await owner.get('/products'),
  );
  const productId = products.find((product) => product.presetKey === 'PMS')!.id;
  const tank = await json<{ id: string }>(
    await owner.post(`/stations/${world.stationId}/tanks`, {
      name: 'Tank 1',
      productId,
      capacityMilli: '33000000',
    }),
    201,
  );
  await json(
    await owner.post(`/stations/${world.stationId}/pumps`, {
      name: 'Pump 1',
      nozzles: [{ name: 'A', tankId: tank.id, startingMeter: '1000' }],
    }),
    201,
  );
  const station = await json<{ pumps: { nozzles: { id: string }[] }[] }>(
    await owner.get(`/stations/${world.stationId}`),
  );
  nozzleId = station.pumps[0]!.nozzles[0]!.id;
  await rows(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
     VALUES ($1, $2, 95000, now() - interval '9 days', $3) RETURNING id`,
    [world.tenantId, productId, world.owner.userId],
  );
  shiftId = (
    await put('shifts', 0, {
      attendant_id: world.attendant.userId,
      mode: 'per_transaction',
      nozzles: JSON.stringify([
        { nozzle_id: nozzleId, opening_meter: '1000', previous_meter: '1000' },
      ]),
    })
  ).id;
});

/** Uploads one record the attendant made at that minute. */
async function put(table: string, minute: number, data: object) {
  const at = new Date(start + minute * MINUTE);
  const id = uuidv7(at.getTime(), randomBytes(10));
  const { results } = await json<{ results: SyncUploadResult[] }>(
    await phone.post('/sync/upload', {
      entries: [
        {
          opId: randomBytes(8).toString('hex'),
          op: 'PUT',
          table,
          id,
          data,
          createdAt: at.toISOString(),
          createdBy: world.attendant.userId,
        },
      ],
    }),
  );
  return { id, ...results[0]! };
}
/** A sale of 10 litres, and its void 20 minutes later with the PIN of `approver`. */
async function voided(approver: Person | { userId: string }) {
  const sold = await put('fuel_sales', 1, {
    shift_id: shiftId,
    nozzle_id: nozzleId,
    entered_as: 'litres',
    quantity_milli: '10000',
    unit_price_kobo: '95000',
    amount_kobo: '950000',
    method: 'cash',
  });
  return put('fuel_sale_voids', 21, {
    sale_id: sold.id,
    reason: 'wrong_amount',
    approved_by: approver.userId,
  });
}
const list = async (client: ApiClient) =>
  json<PinApprovalItem[]>(await client.get('/sync/pin-approvals'));
const attention = async () => json<SyncAttentionItem[]>(await manager.get('/sync/attention'));

it('SHF-06 ROLE-03 the manager named sees what was approved with their PIN, and nobody else does', async () => {
  await deviceClient(baseUrl, world, world.manager);
  const result = await voided(world.manager);
  expect(result.status).toBe('applied');
  expect(result.code).toBeUndefined();
  const mine = await list(manager);
  expect(mine).toMatchObject([
    {
      kind: 'fuel_void',
      about: 'Fuel sale on Pump 1 A',
      amountKobo: '950000',
      askedByName: world.attendant.name,
      approvedAt: new Date(start + 21 * MINUTE).toISOString(),
      notMe: null,
    },
  ]);
  expect(await list(owner)).toEqual([]);
  // Only the person named can speak for themselves.
  expect((await owner.post(`/sync/pin-approvals/${mine[0]!.id}/not-me`, {})).status).toBe(404);
  expect(await attention()).toEqual([]);
});

it('SHF-06 NOT-02 "This was not me" tells the owner and marks the record once, and changes no money', async () => {
  await deviceClient(baseUrl, world, world.manager);
  const made = await voided(world.manager);
  const before = await rows(`SELECT * FROM fuel_sale_voids WHERE tenant_id = $1`);
  const [approval] = await list(manager);
  const path = `/sync/pin-approvals/${approval!.id}/not-me`;
  expect((await manager.post(path, { note: 'I was at home' })).status).toBe(204);
  expect((await manager.post(path, { note: 'Again' })).status).toBe(204);

  expect((await list(manager))[0]!.notMe).toMatchObject({ note: 'I was at home' });
  expect(await attention()).toMatchObject([
    { recordId: made.id, status: 'applied', code: 'APPROVAL_DENIED' },
  ]);
  expect(await rows(`SELECT * FROM fuel_sale_voids WHERE tenant_id = $1`)).toEqual(before);
  const inbox = await json<NotificationInbox>(await owner.get('/notifications'));
  const told = inbox.items.filter((item) => item.type === 'security_notice');
  expect(told).toHaveLength(1);
  // NOT-05: names and amounts are in the detail, never in what a push message shows.
  expect(told[0]!.body).not.toContain(world.manager.name);
  expect(told[0]!.detail).toContain('₦9,500.00');
  expect(
    await rows(
      `SELECT entity_id, reason FROM audit_log WHERE tenant_id = $1 AND action = 'pin_approval.denied'`,
    ),
  ).toEqual([{ entity_id: made.id, reason: 'I was at home' }]);
});

it('SHF-06 ROLE-03 a name that does not fit is flagged at once, and the record counts', async () => {
  const flagged = { status: 'applied', code: 'APPROVER_TO_CHECK' };
  // No right, never signed in on this phone, and nobody of this business.
  for (const [who, why] of [
    [world.attendant, 'made the record too'],
    [world.manager, 'never signed in on this phone'],
    [{ userId: uuidv7(start, randomBytes(10)) }, 'nobody of this business'],
  ] as const) {
    const result = await voided(who);
    expect(result).toMatchObject(flagged);
    expect(result.reason).toContain(why);
  }
  expect(await attention()).toHaveLength(3);

  // Somebody who left before it, and somebody who left after it.
  await deviceClient(baseUrl, world, world.manager);
  const leave = (at: number) =>
    rows(
      `UPDATE memberships SET deactivated_at = $3 WHERE tenant_id = $1 AND user_id = $2 RETURNING id`,
      [world.tenantId, world.manager.userId, new Date(start + at * MINUTE)],
    );
  await leave(10);
  expect((await voided(world.manager)).reason).toContain('no right to approve this');
  await leave(40);
  expect((await voided(world.manager)).reason).toContain('has left or lost the right since');
});
