// EXP1-01, EXP1-02, EXP1-05, BR-APR-04 (P1.6): the back office's Expenses page, its categories and the
// stations' limits.
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type {
  ExpenseApproverOption,
  ExpenseCategory,
  ExpenseSettingSummary,
  ExpensesPage,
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
import { testNow } from '../support/clock.js';

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;
let world: World;
let attendant: ApiClient;
let managerDevice: ApiClient;
let owner: ApiClient;
let manager: ApiClient;
let diesel: string;
let cleaning: string;
let nozzle: string;

const MINUTE = 60_000;
let start: number;
const at = (minutes: number) => new Date(start - 60 * MINUTE + minutes * MINUTE);
const naira = (amount: number) => String(amount * 100);
const day = (offset: number) => new Date(start + offset * 86_400_000).toISOString().slice(0, 10);
const period = () => `from=${day(-2)}&to=${day(2)}`;

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
});
afterAll(() => app?.close());

beforeEach(async () => {
  start = testNow();
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  manager = await signIn(baseUrl, world.manager.email, world.tenantId);
  attendant = await deviceClient(baseUrl, world, world.attendant);
  managerDevice = await deviceClient(baseUrl, world, world.manager);
  const presets = await rows<{ id: string; preset_key: string }>(
    `SELECT id, preset_key FROM expense_categories
     WHERE tenant_id = $1 AND preset_key IN ('generator_diesel', 'cleaning')`,
  );
  diesel = presets.find((each) => each.preset_key === 'generator_diesel')!.id;
  cleaning = presets.find((each) => each.preset_key === 'cleaning')!.id;
});

const read = async <T>(response: Response) => (await response.json()) as T;
const rows = <T extends object>(text: string, values: unknown[] = [world.tenantId]) =>
  withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);

/** Uploads one record as if `person` made it on the station's device at that minute. */
async function put(table: string, minute: number, data: object, person: Person, from: ApiClient) {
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
  const body = await read<{ results: { status: string; code?: string; reason?: string }[] }>(
    response,
  );
  expect([body.results[0]!.status, body.results[0]!.reason]).toEqual(['applied', undefined]);
  return id;
}

/** A bank-transfer expense the station manager makes on the station's device. */
const byManager = (minute: number, amount: number, categoryId = diesel) =>
  put(
    'expenses',
    minute,
    {
      category_id: categoryId,
      amount_kobo: naira(amount),
      payee: `Payee ${minute}`,
      source: 'bank_transfer',
      spent_on: day(0),
      note: null,
    },
    world.manager,
    managerDevice,
  );

/** A shift-cash expense the attendant makes from their own shift. */
async function byAttendant(minute: number, amount: number) {
  const [pms] = await rows<{ id: string }>(
    `SELECT id FROM products WHERE tenant_id = $1 AND preset_key = 'PMS'`,
  );
  const tank = await read<{ id: string }>(
    await owner.post(`/stations/${world.stationId}/tanks`, {
      name: 'Tank 1',
      productId: pms!.id,
      capacityMilli: '33000000',
    }),
  );
  await owner.post(`/stations/${world.stationId}/pumps`, {
    name: 'Pump 1',
    nozzles: [{ name: 'A', tankId: tank.id, startingMeter: '1000' }],
  });
  const station = await read<{ pumps: { nozzles: { id: string }[] }[] }>(
    await owner.get(`/stations/${world.stationId}`),
  );
  nozzle = station.pumps[0]!.nozzles[0]!.id;
  await rows(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
     VALUES ($1, $2, 95000, $3, $4)`,
    [world.tenantId, pms!.id, new Date(Date.now() - 86_400_000), world.owner.userId],
  );
  const shift = await put(
    'shifts',
    minute - 1,
    {
      attendant_id: world.attendant.userId,
      mode: 'per_transaction',
      nozzles: JSON.stringify([
        { nozzle_id: nozzle, opening_meter: '1000', previous_meter: '1000' },
      ]),
    },
    world.attendant,
    attendant,
  );
  return put(
    'expenses',
    minute,
    {
      category_id: diesel,
      amount_kobo: naira(amount),
      payee: 'Tunde Fuels',
      source: 'shift_cash',
      shift_id: shift,
      spent_on: day(0),
      note: null,
    },
    world.attendant,
    attendant,
  );
}

const pageOf = async (who: ApiClient, more = '') =>
  read<ExpensesPage>(await who.get(`/expenses?${period()}${more}`));

describe('the Expenses page', () => {
  it('EXP1-05 adds up approved, pending and rejected by category, station and day; a withdrawn one is in none', async () => {
    await byManager(1, 15_000); // approved automatically
    await byManager(2, 30_000, cleaning); // waits
    const rejected = await byManager(3, 25_000); // waits, then rejected
    const withdrawn = await byManager(4, 40_000); // waits, then withdrawn by its maker
    expect(
      (await owner.post(`/expenses/${rejected}/decision`, { decision: 'rejected' })).status,
    ).toBe(204);
    expect(
      (await manager.post(`/expenses/${withdrawn}/decision`, { decision: 'withdrawn' })).status,
    ).toBe(204);

    const page = await pageOf(owner);
    expect(page.expenses.map((each) => [each.amountKobo, each.status])).toEqual([
      [naira(40_000), 'withdrawn'],
      [naira(25_000), 'rejected'],
      [naira(30_000), 'pending'],
      [naira(15_000), 'approved'],
    ]);
    expect(page.byCategory).toEqual([
      {
        categoryId: diesel,
        approvedKobo: naira(15_000),
        pendingKobo: '0',
        rejectedKobo: naira(25_000),
        count: 2,
      },
      {
        categoryId: cleaning,
        approvedKobo: '0',
        pendingKobo: naira(30_000),
        rejectedKobo: '0',
        count: 1,
      },
    ]);
    const all = {
      approvedKobo: naira(15_000),
      pendingKobo: naira(30_000),
      rejectedKobo: naira(25_000),
      count: 3,
    };
    expect(page.byStation).toEqual([{ stationId: world.stationId, ...all }]);
    expect(page.byDay).toEqual([{ tradingDay: page.expenses[0]!.tradingDay, ...all }]);

    // The status filter narrows the list, not the totals.
    const pending = await pageOf(owner, '&status=pending');
    expect(pending.expenses.map((each) => each.amountKobo)).toEqual([naira(30_000)]);
    expect(pending.byStation).toEqual(page.byStation);
  });

  it('EXP1-02 BR-APR-04 says who decided and what the person asking may do now', async () => {
    const auto = await byManager(1, 15_000);
    const waiting = await byManager(2, 30_000);

    const forOwner = await pageOf(owner);
    const shown = (page: ExpensesPage, id: string) => page.expenses.find((each) => each.id === id)!;
    expect(shown(forOwner, auto)).toMatchObject({
      status: 'approved',
      decidedBy: 'Approved automatically',
      madeBy: expect.any(String),
      payee: 'Payee 1',
      source: 'bank_transfer',
      hasReceipt: false,
      may: { approve: false, reject: false, withdraw: false, reverse: true },
    });
    expect(shown(forOwner, waiting).may).toEqual({
      approve: true,
      reject: true,
      withdraw: false,
      reverse: false,
    });
    // The maker decides nothing of their own, but may withdraw it.
    const forManager = await pageOf(manager);
    expect(shown(forManager, waiting).may).toEqual({
      approve: false,
      reject: false,
      withdraw: true,
      reverse: false,
    });
    expect(shown(forManager, auto).may.reverse).toBe(false);
  });

  it('EXP1-02 a manager decides an attendant’s expense within the limit only, unless named', async () => {
    const above = await byAttendant(5, 30_000);
    const forManager = async () =>
      (await pageOf(manager)).expenses.find((each) => each.id === above)!.may;
    expect(await forManager()).toMatchObject({ approve: false, reject: false });
    expect(
      (await manager.post(`/expenses/${above}/decision`, { decision: 'approved' })).status,
    ).toBe(403);

    const named = await owner.request('PUT', `/expenses/settings/${world.stationId}`, {
      auto_approve_limit_kobo: naira(20_000),
      approver_id: world.manager.userId,
    });
    expect(named.status).toBe(200);
    expect(await forManager()).toMatchObject({ approve: true, reject: true });
    expect(
      (await manager.post(`/expenses/${above}/decision`, { decision: 'approved' })).status,
    ).toBe(204);
    const after = (await pageOf(owner)).expenses.find((each) => each.id === above)!;
    expect(after).toMatchObject({ status: 'approved', source: 'shift_cash' });
    expect(after.decidedBy).not.toBe('Approved automatically');
  });

  it('ROLE-02 a manager sees only their stations, and the period is checked', async () => {
    await byManager(1, 15_000);
    expect(
      (await manager.get(`/expenses?${period()}&stationId=${world.otherStationId}`)).status,
    ).toBe(404);
    expect((await manager.get(`/expenses?${period()}&stationId=${world.stationId}`)).status).toBe(
      200,
    );
    expect((await owner.get(`/expenses?from=${day(2)}&to=${day(-2)}`)).status).toBe(400);
    expect((await owner.get(`/expenses?from=${day(-400)}&to=${day(0)}`)).status).toBe(400);
    expect((await owner.get('/expenses')).status).toBe(400);
  });
});

describe('the categories', () => {
  it('EXP1-01 the owner adds, renames, archives and brings back a category; names stay unique', async () => {
    const added = await owner.post('/expenses/categories', { kind: 'operational', name: 'Water' });
    expect(added.status).toBe(201);
    const water = await read<ExpenseCategory>(added);
    expect(water).toMatchObject({
      kind: 'operational',
      name: 'Water',
      presetKey: null,
      archived: false,
    });
    expect(
      (await owner.post('/expenses/categories', { kind: 'administrative', name: ' water ' }))
        .status,
    ).toBe(409);

    const renamed = await owner.patch(`/expenses/categories/${cleaning}`, {
      name: 'Cleaning and waste',
    });
    expect(await read<ExpenseCategory>(renamed)).toMatchObject({
      name: 'Cleaning and waste',
      presetKey: 'cleaning',
    });
    expect(
      await read<ExpenseCategory>(
        await owner.patch(`/expenses/categories/${water.id}`, { archived: true }),
      ),
    ).toMatchObject({ archived: true });
    // An archived name is free again, so bringing the old one back clashes.
    expect(
      (await owner.post('/expenses/categories', { kind: 'operational', name: 'Water' })).status,
    ).toBe(201);
    expect(
      (await owner.patch(`/expenses/categories/${water.id}`, { archived: false })).status,
    ).toBe(409);
    expect((await owner.patch(`/expenses/categories/${water.id}`, {})).status).toBe(400);

    const list = await read<ExpenseCategory[]>(await manager.get('/expenses/categories'));
    expect(list.filter((each) => each.name === 'Water').map((each) => each.archived)).toEqual(
      expect.arrayContaining([true, false]),
    );
    expect(list[0]!.kind).toBe('operational');
    expect(list.at(-1)!.kind).toBe('administrative');

    const audit = await rows<{ action: string }>(
      `SELECT action FROM audit_log WHERE tenant_id = $1 AND entity_type = 'expense_category'
       ORDER BY seq`,
    );
    expect(audit.map((each) => each.action)).toEqual([
      'expense.category.add',
      'expense.category.change',
      'expense.category.change',
      'expense.category.add',
    ]);
  });

  it('EXP1-01 ROLE-06 only the owner keeps the categories', async () => {
    expect(
      (await manager.post('/expenses/categories', { kind: 'operational', name: 'Water' })).status,
    ).toBe(403);
    expect((await manager.patch(`/expenses/categories/${diesel}`, { archived: true })).status).toBe(
      403,
    );
  });
});

describe('the limits', () => {
  it('EXP1-02 the owner sets a station’s limit and named approver from now on; earlier expenses keep theirs', async () => {
    const before = await read<ExpenseSettingSummary[]>(await manager.get('/expenses/settings'));
    expect(before).toEqual([
      {
        stationId: world.stationId,
        autoApproveLimitKobo: naira(20_000),
        approverId: null,
        approverName: null,
        effectiveFrom: null,
      },
    ]);
    const made = await byManager(1, 15_000);

    const approvers = await read<ExpenseApproverOption[]>(
      await owner.get(`/expenses/settings/${world.stationId}/approvers`),
    );
    expect(approvers.map((each) => each.id).sort()).toEqual(
      [world.owner.userId, world.manager.userId].sort(),
    );
    // The attendant approves nothing, so cannot be named.
    expect(
      (
        await owner.request('PUT', `/expenses/settings/${world.stationId}`, {
          auto_approve_limit_kobo: naira(10_000),
          approver_id: world.attendant.userId,
        })
      ).status,
    ).toBe(400);
    const set = await owner.request('PUT', `/expenses/settings/${world.stationId}`, {
      auto_approve_limit_kobo: naira(10_000),
      approver_id: world.manager.userId,
    });
    expect(set.status).toBe(200);
    expect(await read<ExpenseSettingSummary>(set)).toMatchObject({
      autoApproveLimitKobo: naira(10_000),
      approverId: world.manager.userId,
      approverName: expect.any(String),
      effectiveFrom: expect.any(String),
    });
    const [kept] = await rows<{ limit_kobo: string }>(
      'SELECT limit_kobo FROM expenses WHERE id = $1',
      [made],
    );
    expect(kept!.limit_kobo).toBe(naira(20_000));
    const all = await rows<{ n: string }>(
      'SELECT count(*)::text AS n FROM expense_settings WHERE tenant_id = $1',
    );
    expect(all[0]!.n).toBe('1');
    const [audit] = await rows<{ before: unknown; after: unknown }>(
      `SELECT before, after FROM audit_log WHERE tenant_id = $1 AND action = 'expense.setting.set'`,
    );
    expect(audit).toMatchObject({
      before: { autoApproveLimitKobo: naira(20_000), approverId: null },
      after: { autoApproveLimitKobo: naira(10_000), approverId: world.manager.userId },
    });
  });

  it('EXP1-02 ROLE-06 only the owner sets limits or sees who may be named', async () => {
    expect(
      (
        await manager.request('PUT', `/expenses/settings/${world.stationId}`, {
          auto_approve_limit_kobo: naira(50_000),
          approver_id: null,
        })
      ).status,
    ).toBe(403);
    expect((await manager.get(`/expenses/settings/${world.stationId}/approvers`)).status).toBe(403);
    expect(
      (
        await owner.request('PUT', `/expenses/settings/${randomUUID()}`, {
          auto_approve_limit_kobo: naira(50_000),
          approver_id: null,
        })
      ).status,
    ).toBe(404);
  });
});
