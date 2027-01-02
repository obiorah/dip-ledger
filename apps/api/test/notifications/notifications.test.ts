// SHF-14, NOT-01, NOT-02, NOT-05: what a shift raises, who hears of it, and on which channels.
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { NotificationInbox, NotificationPreference } from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { uuidv7 } from '@dip-ledger/domain';
import { MailService } from '../../src/mail/mail.service.js';
import { DeliveryService } from '../../src/notifications/delivery.service.js';
import { JobQueue } from '../../src/notifications/job-queue.js';
import { TOLD_AFTER_MS } from '../../src/notifications/record-changes.interceptor.js';
import { PushService } from '../../src/notifications/push.service.js';
import { JobsModule } from '../../src/worker.module.js';
import {
  bootApp,
  client,
  createWorld,
  deviceClient,
  signIn,
  type ApiClient,
  type Person,
  type World,
} from '../support/world.js';

let app: INestApplication;
let worker: TestingModule;
let delivery: DeliveryService;
let mail: MailService;
let push: PushService;
let baseUrl: string;
let adminUrl: string;
let world: World;
let owner: ApiClient;
let managerWeb: ApiClient;
let attendant: ApiClient;
let manager: ApiClient;
let pumpId: string;
let nozzleA: string;
let pms: string;

const MINUTE = 60_000;
const start = Date.now() - 60 * MINUTE;
const at = (minutes: number) => new Date(start + minutes * MINUTE);

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
  // What apps/worker runs.
  worker = await Test.createTestingModule({ imports: [JobsModule] }).compile();
  await worker.init();
  delivery = worker.get(DeliveryService);
  mail = worker.get(MailService);
  push = worker.get(PushService);
});
afterAll(async () => {
  await worker?.close();
  await app?.close();
});

beforeEach(async () => {
  vi.restoreAllMocks();
  mail.sent.length = 0;
  push.sent.length = 0;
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
    nozzles: [{ name: 'A', tankId, startingMeter: '1000' }],
  });
  const station = await read<{ pumps: { id: string; nozzles: { id: string }[] }[] }>(
    await owner.get(`/stations/${world.stationId}`),
  );
  pumpId = station.pumps[0]!.id;
  nozzleA = station.pumps[0]!.nozzles[0]!.id;
  await rows(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
     VALUES ($1, $2, 100000, $3, $4) RETURNING id`,
    [world.tenantId, pms, new Date(start - 86_400_000), world.owner.userId],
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

const opening = (person: Person, meter: string, previous = meter) => ({
  attendant_id: person.userId,
  mode: 'per_transaction',
  nozzles: JSON.stringify([{ nozzle_id: nozzleA, opening_meter: meter, previous_meter: previous }]),
});
async function open(minute = 0, meter = '1000', person = world.attendant, from = attendant) {
  const shift = await put('shifts', minute, opening(person, meter), person, from);
  expect(shift).toMatchObject({ status: 'applied' });
  return shift.id;
}
/** 100 litres at ₦1,000, so ₦100,000 is expected; `short` naira of it is missing. */
async function close(
  shiftId: string,
  short: number,
  { minute = 50, meter = '1100', person = world.attendant, from = attendant } = {},
) {
  const closed = await put(
    'shift_closings',
    minute,
    {
      shift_id: shiftId,
      nozzles: JSON.stringify([{ nozzle_id: nozzleA, closing_meter: meter }]),
      declared_cash_kobo: String((100_000 - short) * 100),
      expected_cash_kobo: '10000000',
    },
    person,
    from,
  );
  expect(closed).toMatchObject({ status: 'applied' });
  return closed.id;
}

/** Who was told what, by name. */
async function told(type?: string) {
  const found = await rows<{ type: string; user_id: string }>(
    'SELECT type, user_id FROM notifications WHERE tenant_id = $1',
  );
  const names = new Map([
    [world.owner.userId, 'owner'],
    [world.manager.userId, 'manager'],
    [world.attendant.userId, 'attendant'],
  ]);
  return found
    .filter((row) => !type || row.type === type)
    .map((row) => (type ? names.get(row.user_id)! : `${row.type} ${names.get(row.user_id)}`))
    .sort();
}
const inbox = async (client: ApiClient) =>
  read<NotificationInbox>(await client.get('/notifications'));
const deliveries = () =>
  rows<{ channel: string; status: string; attempts: number; last_error: string | null }>(
    `SELECT d.channel, d.status, d.attempts, d.last_error FROM notification_deliveries d
     WHERE d.tenant_id = $1 ORDER BY d.channel`,
  );
const choose = (client: ApiClient, type: string, channel: string, enabled: boolean) =>
  client.request('PUT', '/notifications/preferences', { type, channel, enabled });

describe('SHF-14 what a shift raises', () => {
  it('SHF-14 a closing meter below the opening one is blocked and tells nobody', async () => {
    const shiftId = await open();
    const closing = {
      shift_id: shiftId,
      nozzles: JSON.stringify([{ nozzle_id: nozzleA, closing_meter: '999' }]),
      declared_cash_kobo: '0',
      expected_cash_kobo: '0',
    };
    expect(await put('shift_closings', 40, closing)).toMatchObject({
      status: 'rejected',
      code: 'METER_WENT_DOWN',
    });
    expect(await told()).toEqual([]);
  });

  it('SHF-14 an opening meter that differs from the last closing is reported to the manager', async () => {
    const opened = await put('shifts', 0, {
      ...opening(world.attendant, '1005', '1000'),
      nozzles: JSON.stringify([
        {
          nozzle_id: nozzleA,
          opening_meter: '1005',
          previous_meter: '1000',
          reason: 'last_reading_wrong',
        },
      ]),
    });
    expect(opened).toMatchObject({ status: 'applied' });
    expect(await told()).toEqual(['meter_anomaly manager']);
    const [item] = (await inbox(managerWeb)).items;
    expect(item!.detail).toBe('Pump 1 A opened at 1,005.0; its last reading was 1,000.0.');
    // RPT-01 Needs you: 5 litres above the last closing meter, on Pump 1 A.
    expect(item!.meterGapMl).toBe('5000');
    expect(item!.meterNozzle).toBe('Pump 1 A');
  });

  it('SHF-14 SET-06 a sale on an out-of-service nozzle is reported', async () => {
    const shiftId = await open();
    await rows(
      `UPDATE pumps SET out_of_service_at = $2, out_of_service_reason = 'Leak' WHERE id = $1 RETURNING id`,
      [pumpId, at(10)],
    );
    const sale = await put('fuel_sales', 20, {
      shift_id: shiftId,
      nozzle_id: nozzleA,
      entered_as: 'litres',
      quantity_milli: '10000',
      unit_price_kobo: '100000',
      amount_kobo: '1000000',
      method: 'cash',
    });
    expect(sale.status).not.toBe('refused');
    expect(await told()).toEqual(['out_of_service_sale manager']);
  });

  it('SHF-14 a shift open longer than 16 hours is reported once, by the worker that comes back for it', async () => {
    await open();
    const jobs = worker.get(JobQueue);
    const opened = at(0).getTime();
    const hours = (n: number) => new Date(opened + n * 60 * MINUTE);
    jobs.captured.length = 0;
    await delivery.check(world.tenantId, hours(15));
    expect(await told()).toEqual([]);
    // It comes back a moment after the 16 hours are over.
    const [again] = jobs.captured;
    expect(again).toMatchObject({ name: 'check', tenantId: world.tenantId });
    expect(again!.delayMs).toBeGreaterThanOrEqual(60 * MINUTE);
    expect(again!.delayMs).toBeLessThan(61 * MINUTE);
    await delivery.check(world.tenantId, hours(16));
    expect(await told()).toEqual([]);
    await delivery.check(world.tenantId, new Date(hours(16).getTime() + 1000));
    await delivery.check(world.tenantId, hours(17));
    expect(await told()).toEqual(['long_shift manager']);
  });

  it('SHF-14 a device asking for its sync token has the worker look at the open shifts', async () => {
    const { captured } = app.get(JobQueue);
    captured.length = 0;
    expect((await attendant.post('/sync/token')).status).toBeLessThan(300);
    expect(captured).toContainEqual(
      expect.objectContaining({ name: 'check', tenantId: world.tenantId }),
    );
  });

  it('SHF-14 SHF-11 a variance above tier 2 asks the owner to decide and tells both', async () => {
    await close(await open(), 15_000);
    expect(await told()).toEqual([
      'approval_requested owner',
      'variance_above_tier2 manager',
      'variance_above_tier2 owner',
    ]);
    const { items, unread } = await inbox(managerWeb);
    expect(unread).toBe(1);
    expect(items[0]).toMatchObject({
      title: 'Large cash variance',
      detail: `${world.attendant.name}’s shift is short by ₦15,000.00.`,
      readAt: null,
    });
  });

  it('DEV-06 NOT-01 a variance closed on a phone nobody is signed in on still reaches the manager', async () => {
    // ADR 0010: the attendant signed out before the phone was back online; it uploads with its credential.
    const signedOut: ApiClient = {
      ...client(baseUrl),
      post: (path: string, body: unknown) =>
        client(baseUrl).request('POST', path, body, {
          'x-device-credential': world.device.credential,
        }),
    };
    await close(await open(0, '1000', world.attendant, signedOut), 15_000, { from: signedOut });
    expect(await told()).toEqual([
      'approval_requested owner',
      'variance_above_tier2 manager',
      'variance_above_tier2 owner',
    ]);
    const { items, unread } = await inbox(managerWeb);
    expect(unread).toBe(1);
    expect(items[0]).toMatchObject({ title: 'Large cash variance' });
  });

  it('SHF-11 a variance a manager may decide asks the managers and the owner', async () => {
    await close(await open(), 5_000);
    expect(await told()).toEqual(['approval_requested manager', 'approval_requested owner']);
  });

  it('SHF-11 a small variance asks nobody', async () => {
    await close(await open(), 500);
    expect(await told()).toEqual([]);
  });

  it('SHF-11 ROLE-03 a manager is not asked to decide on their own shift', async () => {
    const shiftId = await open(0, '1000', world.manager, manager);
    await close(shiftId, 5_000, { person: world.manager, from: manager });
    expect(await told()).toEqual(['approval_requested owner']);
  });

  it('SHF-14 the same attendant short on 3 of their last 7 shifts is reported at the third', async () => {
    let meter = 1000;
    const work = async (index: number, short: number) => {
      const shiftId = await open(index * 2, String(meter));
      meter += 100;
      await close(shiftId, short, { minute: index * 2 + 1, meter: String(meter) });
    };
    await work(0, 1_100);
    await work(1, 0);
    await work(2, 1_100);
    await work(3, -1_100);
    expect(await told('repeated_shortages')).toEqual([]);
    await work(4, 1_100);
    expect(await told('repeated_shortages')).toEqual(['manager', 'owner']);
    // Four good shifts later the last 7, the third to the ninth, hold two shortages.
    for (const index of [5, 6, 7, 8]) await work(index, 0);
    expect(await told('repeated_shortages')).toHaveLength(2);
    await work(9, 1_100);
    // The fourth to the tenth hold the fifth and the tenth only, so nobody is told again.
    expect(await told('repeated_shortages')).toEqual(['manager', 'owner']);
  });

  it('SHF-14 a shortage tier 1 closes by itself does not count, by the tenant’s own setting', async () => {
    const work = async (index: number, short: number) => {
      const meter = 1000 + index * 100;
      const shiftId = await open(index * 2, String(meter));
      await close(shiftId, short, { minute: index * 2 + 1, meter: String(meter + 100) });
    };
    // Exactly ₦1,000 short, three times: tier 1 closes each by itself.
    for (const index of [0, 1, 2]) await work(index, 1_000);
    expect(await told()).toEqual([]);
    const lowered = await rows(
      'UPDATE tenants SET variance_tier1_kobo = 50000 WHERE id = $1 RETURNING id',
    );
    expect(lowered).toHaveLength(1);
    // With tier 1 at ₦500 the same three count, so a fourth shortage is reported.
    await work(3, 600);
    expect(await told('repeated_shortages')).toEqual(['manager', 'owner']);
  });

  it('SHF-14 the owner hears of a station that has no manager', async () => {
    await rows('UPDATE memberships SET deactivated_at = now() WHERE id = $1 RETURNING id', [
      world.manager.membershipId,
    ]);
    await open();
    await delivery.check(world.tenantId, new Date(at(0).getTime() + 17 * 60 * MINUTE));
    expect(await told()).toEqual(['long_shift owner']);
  });

  it('SHF-12 NOT-02 the person who asked hears what was decided', async () => {
    const declarationId = await close(await open(), 5_000);
    const decided = await managerWeb.post(`/shifts/approvals/${declarationId}/decision`, {
      decision: 'reject',
      comment: 'Count the ₦500 notes again',
    });
    expect(decided.status).toBeLessThan(300);
    expect(await told('approval_decided')).toEqual(['attendant']);
    expect((await inbox(attendant)).items[0]).toMatchObject({
      title: 'Cash sent back for a recount',
      detail: expect.stringContaining('Count the ₦500 notes again') as string,
    });
  });

  it('SHF-14 an alert exists only if the record that raised it does', async () => {
    const shiftId = await open();
    // Refused for a reason of its own: nothing was closed, so nothing waits for approval.
    expect(
      await put('shift_closings', 50, {
        shift_id: shiftId,
        nozzles: '[]',
        declared_cash_kobo: '0',
        expected_cash_kobo: '0',
      }),
    ).toMatchObject({ status: 'rejected' });
    expect(await told()).toEqual([]);
  });
});

describe('NOT-01 the inbox', () => {
  it('NOT-01 shows a person their own notifications until they read them', async () => {
    await close(await open(), 15_000);
    const before = await inbox(owner);
    expect(before.unread).toBe(2);
    const { id } = before.items.find(({ type }) => type === 'approval_requested')!;
    const other = before.items.find((item) => item.id !== id)!.id;
    expect((await owner.post('/notifications/read', { ids: [id] })).status).toBe(204);
    const after = await inbox(owner);
    expect(after.unread).toBe(1);
    const readAt = (inboxNow: NotificationInbox) =>
      inboxNow.items.find((item) => item.id === id)!.readAt;
    expect(readAt(after)).not.toBeNull();
    // Reading twice keeps the first time.
    expect((await owner.post('/notifications/read', { ids: [id, id] })).status).toBe(204);
    expect(readAt(await inbox(owner))).toBe(readAt(after));
    expect((await inbox(owner)).items.find((item) => item.id === other)!.readAt).toBeNull();
    expect((await inbox(managerWeb)).unread).toBe(1);
  });

  it('NOT-01 a notification about a shift of an earlier day carries that shift’s trading day', async () => {
    // A day before, after the price set in beforeAll.
    const dayBefore = -24 * 60 + 10;
    const shiftId = await open(dayBefore);
    await close(shiftId, 15_000, { minute: dayBefore + 50 });
    const [shift] = await rows<{ day: string }>(
      `SELECT to_char(trading_day, 'YYYY-MM-DD') AS day FROM shifts WHERE id = $1`,
      [shiftId],
    );
    const items = (await inbox(owner)).items.filter((item) => item.entityId === shiftId);
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((item) => item.tradingDay === shift!.day)).toBe(true);
    expect(shift!.day < new Date().toISOString().slice(0, 10)).toBe(true);
  });

  it('NOT-01 nobody marks a colleague’s notification as read, on the web or from a device', async () => {
    await close(await open(), 15_000);
    const ownersId = (await inbox(owner)).items[0]!.id;
    const managersId = (await inbox(managerWeb)).items[0]!.id;
    const refused = await managerWeb.post('/notifications/read', { ids: [managersId, ownersId] });
    expect(refused.status).toBe(404);
    expect(
      await put(
        'notification_reads',
        55,
        { notification_id: ownersId, user_id: world.owner.userId },
        world.manager,
        manager,
      ),
    ).toMatchObject({ status: 'rejected' });
    expect(await rows('SELECT id FROM notification_reads WHERE tenant_id = $1')).toEqual([]);
  });

  it('NOT-01 takes what was read on a device, at the time it was read', async () => {
    await close(await open(), 15_000);
    const id = (await inbox(managerWeb)).items[0]!.id;
    const readThere = () =>
      put('notification_reads', 55, { notification_id: id }, world.manager, manager);
    expect(await readThere()).toMatchObject({ status: 'applied' });
    expect((await inbox(managerWeb)).items[0]!.readAt).toBe(at(55).toISOString());
    // Read on another device too, or on the web meanwhile: nothing is refused.
    expect(await readThere()).toMatchObject({ status: 'applied' });
    expect(await rows('SELECT id FROM notification_reads WHERE tenant_id = $1')).toHaveLength(1);
  });

  it('NOT-01 needs a signed-in person', async () => {
    const response = await fetch(new URL('/notifications', baseUrl));
    expect(response.status).toBe(401);
  });
});

describe('NOT-01 live messages', () => {
  const cookies = (client: ApiClient) =>
    [...(client as ApiClient & { cookies: Map<string, string> }).cookies]
      .map(([name, value]) => `${name}=${value}`)
      .join('; ');
  const connect = (headers: Record<string, string>, path = '/live') =>
    new WebSocket(new URL(path, baseUrl.replace('http', 'ws')), { headers });
  const origin = () => process.env.APP_URL!;
  /** The status a socket was refused with. */
  const refusal = (socket: WebSocket) =>
    new Promise<number | 'opened'>((resolve) => {
      socket.on('unexpected-response', (_request, response) => resolve(response.statusCode!));
      socket.on('open', () => {
        socket.close();
        resolve('opened');
      });
      socket.on('error', () => undefined);
    });

  it('NOT-01 tells an open page its inbox changed, and no one else’s page', async () => {
    const heard = { owner: 0, attendant: 0 };
    const messages: string[] = [];
    // PERF-5: 'changed' goes to every page of the business, and is not about an inbox.
    const inboxOnly = (data: Buffer) => data.toString() === 'inbox';
    const page = connect({ origin: origin(), cookie: cookies(owner) });
    page.on('message', (data: Buffer) => {
      messages.push(data.toString());
      if (inboxOnly(data)) heard.owner++;
    });
    const attendantWeb = await signIn(baseUrl, world.attendant.email, world.tenantId);
    const other = connect({ origin: origin(), cookie: cookies(attendantWeb) });
    other.on('message', (data: Buffer) => inboxOnly(data) && heard.attendant++);
    try {
      // One on connecting, for what happened before.
      await expect.poll(() => heard, { timeout: 10_000 }).toEqual({ owner: 1, attendant: 1 });
      await close(await open(), 5_000);
      await delivery.deliver(world.tenantId);
      await expect.poll(() => heard.owner, { timeout: 10_000 }).toBe(2);
      await owner.post('/notifications/read', { ids: [(await inbox(owner)).items[0]!.id] });
      await expect.poll(() => heard.owner, { timeout: 10_000 }).toBe(3);
      expect(heard.attendant).toBe(1);
      // The message itself says nothing about what happened.
      expect(messages.filter((each) => !['inbox', 'changed'].includes(each))).toEqual([]);
    } finally {
      page.terminate();
      other.terminate();
    }
  });

  it('PERF-5 a record tells every open page of the business once, and no page of another', async () => {
    const elsewhere = await createWorld(adminUrl);
    const stranger = await signIn(baseUrl, elsewhere.owner.email, elsewhere.tenantId);
    const heard: Record<'owner' | 'manager' | 'stranger', string[]> = {
      owner: [],
      manager: [],
      stranger: [],
    };
    const pages = (
      [
        ['owner', owner],
        ['manager', managerWeb],
        ['stranger', stranger],
      ] as const
    ).map(([name, who]) => {
      const page = connect({ origin: origin(), cookie: cookies(who) });
      page.on('message', (data: Buffer) => heard[name].push(data.toString()));
      return page;
    });
    const told = (name: keyof typeof heard) => heard[name].filter((each) => each === 'changed');
    try {
      await expect
        .poll(() => Object.values(heard).every((each) => each.length > 0), { timeout: 10_000 })
        .toBe(true);
      // Let what the tests before this one recorded be told first.
      await new Promise((resolve) => setTimeout(resolve, TOLD_AFTER_MS + 300));
      for (const each of Object.values(heard)) each.length = 0;
      // Three uploads of a phone at one moment are told once.
      await open();
      await owner.get('/notifications');
      await expect.poll(() => told('owner'), { timeout: 10_000 }).toEqual(['changed']);
      expect(told('manager')).toEqual(['changed']);
      // Reading is no record, and the other business heard nothing.
      await new Promise((resolve) => setTimeout(resolve, TOLD_AFTER_MS + 300));
      expect(told('owner')).toHaveLength(1);
      expect(told('stranger')).toEqual([]);
    } finally {
      for (const page of pages) page.terminate();
    }
  });

  it('NOT-01 refuses a socket without a session, from another site, or of someone who has left', async () => {
    const cookie = cookies(managerWeb);
    expect(await refusal(connect({ origin: origin() }))).toBe(401);
    expect(await refusal(connect({ origin: 'https://example.com', cookie }))).toBe(403);
    expect(await refusal(connect({ cookie }))).toBe(403);
    expect(await refusal(connect({ origin: origin(), cookie }, '/other'))).toBe(404);
    expect(await refusal(connect({ origin: origin(), cookie }))).toBe('opened');
    await rows('UPDATE memberships SET deactivated_at = now() WHERE id = $1 RETURNING id', [
      world.manager.membershipId,
    ]);
    expect(await refusal(connect({ origin: origin(), cookie }))).toBe(401);
  });
});

describe('NOT-01 email', () => {
  it('NOT-01 NOT-05 sends an approval request by email, with the amount and a link', async () => {
    await close(await open(), 15_000);
    await delivery.deliver(world.tenantId);
    const toOwner = mail.sent.filter(
      ({ to, subject }) => to === world.owner.email && subject === 'Cash variance to approve',
    );
    expect(toOwner).toHaveLength(1);
    expect(toOwner[0]!.text).toContain('₦15,000.00');
    expect(toOwner[0]!.text).toContain(`${process.env.APP_URL}/notifications`);
    expect((await deliveries()).map(({ status }) => status)).toEqual(Array(6).fill('sent'));
    // Running the job again sends nothing twice.
    await delivery.deliver(world.tenantId);
    expect(mail.sent).toHaveLength(3);
  });

  it('NOT-01 tries an email again, and gives up after five tries; the inbox keeps it', async () => {
    await close(await open(0, '1000', world.manager, manager), 5_000, {
      person: world.manager,
      from: manager,
    });
    const send = vi.spyOn(mail, 'deliver').mockRejectedValue(new Error('mail is down'));
    for (let attempt = 1; attempt <= 4; attempt++)
      await expect(delivery.deliver(world.tenantId)).rejects.toThrow('1 not delivered yet');
    expect(await deliveries()).toEqual([
      { channel: 'email', status: 'pending', attempts: 4, last_error: 'Error: mail is down' },
      { channel: 'in_app', status: 'sent', attempts: 1, last_error: null },
    ]);
    await delivery.deliver(world.tenantId);
    expect((await deliveries())[0]).toMatchObject({ status: 'failed', attempts: 5 });
    await delivery.deliver(world.tenantId);
    expect(send).toHaveBeenCalledTimes(5);
    expect((await inbox(owner)).unread).toBe(1);
  });

  it('NOT-01 two workers at once send an email once', async () => {
    await close(await open(), 15_000);
    await Promise.all([delivery.deliver(world.tenantId), delivery.deliver(world.tenantId)]);
    expect(mail.sent.map(({ to, subject }) => `${to} ${subject}`).sort()).toEqual(
      [
        `${world.owner.email} Cash variance to approve`,
        `${world.owner.email} Large cash variance`,
        `${world.manager.email} Large cash variance`,
      ].sort(),
    );
  });

  it('NOT-01 PLT-10 sends nothing more to someone who has left', async () => {
    await close(await open(), 15_000);
    await rows('UPDATE memberships SET deactivated_at = now() WHERE id = $1 RETURNING id', [
      world.manager.membershipId,
    ]);
    await delivery.deliver(world.tenantId);
    expect(mail.sent.map(({ to }) => to)).toEqual([world.owner.email, world.owner.email]);
    // Nor is anyone who has left told of anything new.
    await open(52, '1100');
    await delivery.check(world.tenantId, new Date(at(52).getTime() + 17 * 60 * MINUTE));
    expect(await told('long_shift')).toEqual(['owner']);
  });

  it('NOT-01 delivers only the tenant’s own', async () => {
    await close(await open(), 15_000);
    await delivery.deliver(randomUUID());
    expect(new Set((await deliveries()).map(({ status }) => status))).toEqual(new Set(['pending']));
  });
});

describe('NOT-07 push messages', () => {
  const browser = (name: string) => ({
    kind: 'browser',
    endpoint: `https://fcm.googleapis.com/fcm/send/${name}`,
    keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) },
  });
  const phone = (name: string) => ({ kind: 'app', token: `ExponentPushToken[${name}]` });
  /** Whose push messages go where. */
  const addresses = async () =>
    (
      await rows<{ token: string; user_id: string }>(
        'SELECT token, user_id FROM push_tokens WHERE tenant_id = $1',
      )
    )
      .map(
        ({ token, user_id }) =>
          `${token.replace(/^.*[/[]|\]$/g, '')} ${
            [world.owner, world.manager, world.attendant].find(({ userId }) => userId === user_id)!
              .name
          }`,
      )
      .sort();
  const turnOn = async (client: ApiClient, body: object) =>
    expect((await client.post('/notifications/push', body)).status).toBe(204);
  const pushed = async () =>
    (await deliveries()).filter(({ channel }) => channel === 'push').map(({ status }) => status);

  it('NOT-01 NOT-05 pushes an approval request to the owner’s browser and the manager’s phone, without amounts or names', async () => {
    await turnOn(owner, browser('owner'));
    await turnOn(manager, phone('tunde'));
    await close(await open(), 5_000);
    await delivery.deliver(world.tenantId);
    expect(push.sent.map(({ to }) => to).sort()).toEqual([
      'ExponentPushToken[tunde]',
      'https://fcm.googleapis.com/fcm/send/owner',
    ]);
    const toOwner = push.sent.find(({ to }) => to.startsWith('https'))!.message;
    expect(toOwner.title).toBe('Cash variance to approve');
    expect(toOwner.notificationId).toBe((await inbox(owner)).items[0]!.id);
    for (const { message } of push.sent) {
      expect(JSON.stringify(message)).not.toContain(world.attendant.name);
      expect(`${message.title} ${message.body}`).not.toMatch(/₦|5,000/);
    }
    expect(await pushed()).toEqual(['sent', 'sent']);
  });

  it('NOT-01 a person with push on nowhere gets the inbox and email only', async () => {
    await close(await open(), 15_000);
    expect(await pushed()).toEqual([]);
  });

  it('NOT-02 push can be turned off for a type, approvals too', async () => {
    await turnOn(owner, browser('owner'));
    expect((await choose(owner, 'approval_requested', 'push', false)).status).toBe(204);
    await close(await open(), 5_000);
    expect(await pushed()).toEqual([]);
  });

  it('NOT-07 signing out ends push there and nowhere else', async () => {
    const elsewhere = await signIn(baseUrl, world.owner.email, world.tenantId);
    await turnOn(owner, browser('office'));
    await turnOn(elsewhere, browser('home'));
    await turnOn(attendant, phone('station'));
    expect((await owner.post('/auth/sign-out', {})).status).toBe(200);
    expect(await addresses()).toEqual([
      `home ${world.owner.name}`,
      `station ${world.attendant.name}`,
    ]);
    expect((await attendant.post('/auth/sign-out', {})).status).toBe(200);
    expect(await addresses()).toEqual([`home ${world.owner.name}`]);
  });

  it('NOT-07 a session that only ran out leaves push on', async () => {
    await turnOn(attendant, phone('station'));
    await rows('DELETE FROM sessions WHERE device_id = $1 RETURNING id', [world.device.id]);
    expect(await addresses()).toHaveLength(1);
    // Signed in again since, the same device still ends it.
    const again = await deviceClient(baseUrl, world, world.attendant);
    expect((await again.post('/auth/sign-out', {})).status).toBe(200);
    expect(await addresses()).toEqual([]);
  });

  it('NOT-07 a shared device tells only the person who signed in last', async () => {
    await turnOn(attendant, phone('station'));
    // The attendant walked away; the manager signs in and has not turned push on yet.
    const next = await deviceClient(baseUrl, world, world.manager);
    expect(await addresses()).toEqual([]);
    await turnOn(next, phone('station'));
    await turnOn(next, phone('station-reinstalled'));
    expect(await addresses()).toEqual([`station-reinstalled ${world.manager.name}`]);
  });

  it('NOT-07 removing the device ends push on it', async () => {
    await turnOn(manager, phone('station'));
    await turnOn(managerWeb, browser('office'));
    expect((await owner.post(`/devices/${world.device.id}/revoke`)).status).toBeLessThan(300);
    expect(await addresses()).toEqual([`office ${world.manager.name}`]);
  });

  it('NOT-07 PLT-10 someone who has left gets no more push messages', async () => {
    await turnOn(managerWeb, browser('office'));
    const left = await owner.post(`/staff/${world.manager.membershipId}/deactivate`, {
      reason: 'Moved',
    });
    expect(left.status).toBeLessThan(300);
    expect(await addresses()).toEqual([]);
  });

  it('NOT-07 turning it off in a browser is for that browser and that person', async () => {
    await turnOn(owner, browser('office'));
    const { endpoint } = browser('office');
    expect((await managerWeb.post('/notifications/push/off', { endpoint })).status).toBe(204);
    expect(await addresses()).toHaveLength(1);
    expect((await owner.post('/notifications/push/off', { endpoint })).status).toBe(204);
    expect(await addresses()).toEqual([]);
  });

  it('NOT-07 only takes a browser maker’s own push address, and an app address from a device', async () => {
    for (const endpoint of [
      'http://fcm.googleapis.com/fcm/send/x',
      'https://fcm.googleapis.com:8443/x',
      'https://127.0.0.1/x',
      'https://fcm.googleapis.com.example.com/x',
      'https://evil-push.apple.com.example/x',
      'postgres://localhost',
    ])
      expect(
        (await owner.post('/notifications/push', { ...browser('x'), endpoint })).status,
        endpoint,
      ).toBe(400);
    expect((await owner.post('/notifications/push', phone('x'))).status).toBe(400);
    expect((await manager.post('/notifications/push', browser('x'))).status).toBe(400);
    expect(await addresses()).toEqual([]);
  });

  it('NOT-07 forgets an address that no longer works, and one that got it is enough', async () => {
    const elsewhere = await signIn(baseUrl, world.owner.email, world.tenantId);
    await turnOn(owner, browser('office'));
    await turnOn(elsewhere, browser('old'));
    vi.spyOn(push, 'send').mockImplementation(({ token }) =>
      Promise.resolve(token.endsWith('old') ? { kind: 'gone' } : { kind: 'sent', ticketId: null }),
    );
    await close(await open(), 5_000);
    await delivery.deliver(world.tenantId);
    expect(await pushed()).toEqual(['sent']);
    expect(await addresses()).toEqual([`office ${world.owner.name}`]);
  });

  it('NOT-01 tries a push message again while its service is down, and not when no address is left', async () => {
    await turnOn(owner, browser('office'));
    const send = vi.spyOn(push, 'send').mockRejectedValue(new Error('Expo: 503'));
    await close(await open(), 5_000);
    await expect(delivery.deliver(world.tenantId)).rejects.toThrow('1 not delivered yet');
    expect(await pushed()).toEqual(['pending']);
    send.mockResolvedValue({ kind: 'gone' });
    await delivery.deliver(world.tenantId);
    expect(await pushed()).toEqual(['failed']);
    expect(await addresses()).toEqual([]);
  });

  it('NOT-06 a push about an approval that cannot be sent goes by email instead', async () => {
    await turnOn(manager, phone('tunde'));
    expect((await choose(managerWeb, 'variance_above_tier2', 'email', false)).status).toBe(204);
    vi.spyOn(push, 'send').mockResolvedValue({ kind: 'gone' });
    await close(await open(), 15_000);
    await delivery.deliver(world.tenantId);
    const toManager = await rows<{ channel: string; status: string }>(
      `SELECT d.channel, d.status FROM notification_deliveries d
         JOIN notifications n ON n.id = d.notification_id
        WHERE d.tenant_id = $1 AND n.user_id = $2 AND n.type = 'variance_above_tier2'
        ORDER BY d.channel`,
      [world.tenantId, world.manager.userId],
    );
    expect(toManager).toEqual([
      { channel: 'email', status: 'sent' },
      { channel: 'in_app', status: 'sent' },
      { channel: 'push', status: 'failed' },
    ]);
    expect(mail.sent.filter(({ to }) => to === world.manager.email)).toHaveLength(1);
  });

  it('NOT-07 asks Expo later what became of a message, and forgets a phone without the app', async () => {
    await turnOn(manager, phone('station'));
    const { captured } = worker.get(JobQueue);
    captured.length = 0;
    await close(await open(), 5_000);
    await delivery.deliver(world.tenantId);
    expect(captured).toContainEqual(
      expect.objectContaining({ name: 'receipts', tenantId: world.tenantId, delayMs: 15 * MINUTE }),
    );
    const receipts = vi.spyOn(push, 'receipts');
    const ticketId = 'ticket-ExponentPushToken[station]';
    receipts.mockResolvedValueOnce([{ ticketId, gone: true, error: 'DeviceNotRegistered' }]);
    await delivery.receipts(randomUUID());
    expect(receipts).not.toHaveBeenCalled();
    await delivery.receipts(world.tenantId);
    expect(receipts).toHaveBeenCalledWith([ticketId]);
    expect(await addresses()).toEqual([]);
  });

  it('NOT-07 gives the back office the key a browser needs', async () => {
    expect(await read(await owner.get('/notifications/push'))).toEqual({
      vapidPublicKey: 'test-public-key',
    });
  });
});

describe('NOT-02 preferences', () => {
  const choicesOf = async (client: ApiClient, type: string) =>
    (await read<NotificationPreference[]>(await client.get('/notifications/preferences'))).find(
      (each) => each.type === type,
    )!.channels;

  it('NOT-02 each type starts with its defaults, and a choice is the person’s own', async () => {
    const channels = (push: boolean, email: boolean) => [
      { channel: 'in_app', enabled: true, locked: true },
      { channel: 'push', enabled: push, locked: false },
      { channel: 'email', enabled: email, locked: false },
    ];
    expect(await choicesOf(managerWeb, 'long_shift')).toEqual(channels(true, false));
    expect((await choose(managerWeb, 'long_shift', 'email', true)).status).toBe(204);
    expect((await choose(managerWeb, 'long_shift', 'push', false)).status).toBe(204);
    expect(await choicesOf(managerWeb, 'long_shift')).toEqual(channels(false, true));
    expect(await choicesOf(owner, 'long_shift')).toEqual(channels(true, false));

    await open();
    await delivery.check(world.tenantId, new Date(at(0).getTime() + 17 * 60 * MINUTE));
    expect(mail.sent.map(({ to, subject }) => [to, subject])).toEqual([
      [world.manager.email, 'Shift open over 16 hours'],
    ]);
    expect((await inbox(managerWeb)).unread).toBe(1);
  });

  it('NOT-02 the inbox is always on, also for a person who once turned it off', async () => {
    const refused = await choose(managerWeb, 'variance_above_tier2', 'in_app', false);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: 'CHANNEL_LOCKED' });
    await rows(
      `INSERT INTO notification_preferences (tenant_id, user_id, type, channel, enabled)
       VALUES ($1, $2, 'variance_above_tier2', 'in_app', false) RETURNING type`,
      [world.tenantId, world.manager.userId],
    );
    await close(await open(), 15_000);
    expect((await inbox(managerWeb)).unread).toBe(1);
  });

  it('NOT-02 emails about approvals can’t be turned off', async () => {
    const refused = await choose(owner, 'approval_requested', 'email', false);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: 'CHANNEL_LOCKED' });
    expect((await choose(owner, 'approval_requested', 'push', false)).status).toBe(204);
    expect(await choicesOf(owner, 'approval_requested')).toEqual([
      { channel: 'in_app', enabled: true, locked: true },
      { channel: 'push', enabled: false, locked: false },
      { channel: 'email', enabled: true, locked: true },
    ]);
  });

  it('NOT-02 refuses a type or channel that does not exist', async () => {
    expect((await choose(owner, 'nothing', 'email', true)).status).toBe(400);
    expect((await choose(owner, 'long_shift', 'sms', true)).status).toBe(400);
  });
});
