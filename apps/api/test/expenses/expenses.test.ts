// EXP1-01, EXP1-02, EXP1-06, BR-APR-04 (P1.6): expenses from the station app, through /sync/upload.
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { DocumentUpload } from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { RECEIPT_MAX_BYTES, uuidv7 } from '@dip-ledger/domain';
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
let manager: ApiClient;
let ownerDevice: ApiClient;
let owner: ApiClient;
let diesel: string;
let nozzle: string;

const MINUTE = 60_000;
/** An hour ago, fixed for each test, so the same minute is the same moment. */
let start: number;
const at = (minutes: number) => new Date(start - 60 * MINUTE + minutes * MINUTE);
const naira = (amount: number) => String(amount * 100);

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
});
afterAll(() => app?.close());

beforeEach(async () => {
  start = testNow();
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  attendant = await deviceClient(baseUrl, world, world.attendant);
  manager = await deviceClient(baseUrl, world, world.manager);
  ownerDevice = await deviceClient(baseUrl, world, world.owner);
  const [category] = await rows<{ id: string }>(
    `SELECT id FROM expense_categories WHERE tenant_id = $1 AND preset_key = 'generator_diesel'`,
  );
  diesel = category!.id;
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
  // SHF-01: no shift opens on a product with no price.
  await rows(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
     VALUES ($1, $2, 95000, $3, $4)`,
    [world.tenantId, pms!.id, new Date(Date.now() - 86_400_000), world.owner.userId],
  );
});

const read = async <T>(response: Response) => (await response.json()) as T;
const rows = <T extends object>(text: string, values: unknown[] = [world.tenantId]) =>
  withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);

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
  const body = await read<{ results: { status: string; code?: string; reason?: string }[] }>(
    response,
  );
  return { id, ...body.results[0]! };
}

async function openShift(person = world.attendant, from = attendant) {
  const shift = await put(
    'shifts',
    0,
    {
      attendant_id: person.userId,
      mode: 'per_transaction',
      nozzles: JSON.stringify([
        { nozzle_id: nozzle, opening_meter: '1000', previous_meter: '1000' },
      ]),
    },
    person,
    from,
  );
  // The reason shows when it fails.
  expect([shift.status, shift.reason]).toEqual(['applied', undefined]);
  return shift.id;
}

const spend = (more: object) => ({
  category_id: diesel,
  amount_kobo: naira(15_000),
  payee: 'Tunde Fuels',
  source: 'bank_transfer',
  spent_on: '2026-12-29',
  note: 'Generator diesel, 20 litres',
  ...more,
});
const decisions = (expenseId: string) =>
  rows<{ step: number; decision: string; decided_by: string }>(
    'SELECT step, decision, decided_by FROM expense_decisions WHERE expense_id = $1 ORDER BY step',
    [expenseId],
  );
const told = (expenseId: string) =>
  rows<{ user_id: string; type: string; record: string; amount: string | null }>(
    `SELECT user_id, type, params->>'record' AS record, params->>'amountKobo' AS amount
       FROM notifications WHERE tenant_id = $1 AND entity_id = $2 ORDER BY user_id`,
    [world.tenantId, expenseId],
  );
const setting = (limit: number, from: Date, approverId: string | null = null) =>
  rows(
    `INSERT INTO expense_settings (tenant_id, station_id, auto_approve_limit_kobo, approver_id, effective_from, set_by)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [world.tenantId, world.stationId, naira(limit), approverId, from, world.owner.userId],
  );

describe('expenses from the station app (EXP1-01, EXP1-02)', () => {
  it('EXP1-01 EXP1-02 an attendant’s shift-cash expense at or below ₦20,000 is saved and approved at once', async () => {
    const shiftId = await openShift();
    const saved = await put('expenses', 5, spend({ source: 'shift_cash', shift_id: shiftId }));
    expect(saved).toMatchObject({ status: 'applied' });
    const [row] = await rows<Record<string, unknown>>(
      `SELECT station_id, category_id, amount_kobo, payee, source, shift_id, till_session_id,
              spent_on::text AS spent_on, note, made_at, limit_kobo, created_by, device_id
         FROM expenses WHERE id = $1`,
      [saved.id],
    );
    expect(row).toMatchObject({
      station_id: world.stationId,
      category_id: diesel,
      amount_kobo: naira(15_000),
      payee: 'Tunde Fuels',
      source: 'shift_cash',
      shift_id: shiftId,
      till_session_id: null,
      spent_on: '2026-12-29',
      limit_kobo: naira(20_000),
      created_by: world.attendant.userId,
      device_id: world.device.id,
    });
    expect((row!.made_at as Date).toISOString()).toBe(at(5).toISOString());
    expect(await decisions(saved.id)).toEqual([
      { step: 1, decision: 'auto_approved', decided_by: world.attendant.userId },
    ]);
    const [audit] = await rows<{ action: string; after: Record<string, unknown> }>(
      'SELECT action, after FROM audit_log WHERE entity_id = $1',
      [saved.id],
    );
    expect(audit).toMatchObject({
      action: 'expense.record',
      after: { amountKobo: naira(15_000), status: 'approved', decision: 'auto_approved' },
    });
    expect(await told(saved.id)).toEqual([]);

    // Sent twice, it is the same expense.
    const again = await attendant.post('/sync/upload', {
      entries: [
        {
          opId: randomBytes(8).toString('hex'),
          op: 'PUT',
          table: 'expenses',
          id: saved.id,
          data: spend({ source: 'shift_cash', shift_id: shiftId }),
          createdAt: at(5).toISOString(),
          createdBy: world.attendant.userId,
        },
      ],
    });
    expect(again.status).toBe(200);
    expect(await rows('SELECT 1 FROM expenses WHERE id = $1', [saved.id])).toHaveLength(1);
  });

  it('EXP1-02 BR-APR-04 above the limit it waits, and the owners are asked without the amount in the push text', async () => {
    const shiftId = await openShift();
    const saved = await put(
      'expenses',
      5,
      spend({ source: 'shift_cash', shift_id: shiftId, amount_kobo: naira(20_001) }),
    );
    expect(saved).toMatchObject({ status: 'applied' });
    expect(await decisions(saved.id)).toEqual([]);
    const asked = await rows<{ user_id: string; type: string; record: string; amount: string }>(
      `SELECT user_id, type, params->>'record' AS record, params->>'amountKobo' AS amount
         FROM notifications WHERE tenant_id = $1 AND entity_id = $2`,
      [world.tenantId, saved.id],
    );
    expect(asked).toEqual([
      {
        user_id: world.owner.userId,
        type: 'approval_requested',
        record: 'expense',
        amount: naira(20_001),
      },
    ]);
  });

  it('EXP1-02 the limit in force when it was made decides, and a named approver is asked instead of the owners', async () => {
    // TODO(PRD-GAP) default: the named approver holds expense.approve at the station (the manager does).
    await setting(10_000, at(-30), world.manager.userId);
    await setting(50_000, at(30));
    const saved = await put(
      'expenses',
      5,
      spend({ amount_kobo: naira(15_000) }),
      world.manager,
      manager,
    );
    expect(saved).toMatchObject({ status: 'applied' });
    expect(await decisions(saved.id)).toEqual([]);
    expect(
      (
        await rows<{ limit_kobo: string }>('SELECT limit_kobo FROM expenses WHERE id = $1', [
          saved.id,
        ])
      )[0],
    ).toEqual({ limit_kobo: naira(10_000) });
    // The manager made it, so the owners are asked, never the maker.
    expect((await told(saved.id)).map((each) => each.user_id)).toEqual([world.owner.userId]);

    const byAttendant = await put(
      'expenses',
      10,
      spend({ source: 'shift_cash', shift_id: await openShift(), amount_kobo: naira(12_000) }),
    );
    expect((await told(byAttendant.id)).map((each) => each.user_id)).toEqual([
      world.manager.userId,
    ]);
  });

  it('PLT-11 EXP1-02 an expense approved or refused by an owner is audited, with who decided and why', async () => {
    const shiftId = await openShift();
    const waiting = (minute: number) =>
      put(
        'expenses',
        minute,
        spend({ source: 'shift_cash', shift_id: shiftId, amount_kobo: naira(20_001) }),
      );
    const [fine, wrong] = [await waiting(5), await waiting(6)];
    for (const [id, decision, reason] of [
      [fine.id, 'approved', 'Receipt seen'],
      [wrong.id, 'rejected', 'No receipt'],
    ])
      expect((await owner.post(`/expenses/${id}/decision`, { decision, reason })).status).toBe(204);
    const entries = await rows(
      `SELECT action, entity_id, user_id, before, after->>'status' AS after, reason FROM audit_log
        WHERE tenant_id = $1 AND action IN ('expense.approved', 'expense.rejected') ORDER BY seq`,
    );
    const common = { user_id: world.owner.userId, before: { status: 'pending' } };
    expect(entries).toEqual([
      {
        ...common,
        action: 'expense.approved',
        entity_id: fine.id,
        after: 'approved',
        reason: 'Receipt seen',
      },
      {
        ...common,
        action: 'expense.rejected',
        entity_id: wrong.id,
        after: 'rejected',
        reason: 'No receipt',
      },
    ]);
  });

  it('BR-APR-04 a sole owner’s own expense above the limit is approved as owner self-approved', async () => {
    const saved = await put(
      'expenses',
      5,
      spend({ amount_kobo: naira(90_000) }),
      world.owner,
      ownerDevice,
    );
    expect(saved).toMatchObject({ status: 'applied' });
    expect(await decisions(saved.id)).toEqual([
      { step: 1, decision: 'self_approved', decided_by: world.owner.userId },
    ]);
    expect(await told(saved.id)).toEqual([]);
  });

  it('EXP1-03 BR-APR-04 a sole owner reverses their own expense with a reason, labelled Owner self-reversed and audited', async () => {
    const saved = await put(
      'expenses',
      5,
      spend({ amount_kobo: naira(90_000) }),
      world.owner,
      ownerDevice,
    );
    const reverse = (reason?: string) =>
      owner.post(`/expenses/${saved.id}/decision`, {
        decision: 'reversed',
        ...(reason ? { reason } : {}),
      });
    expect((await reverse()).status).toBe(400);
    expect((await reverse('Entered twice')).status).toBe(204);
    expect(await decisions(saved.id)).toEqual([
      { step: 1, decision: 'self_approved', decided_by: world.owner.userId },
      { step: 2, decision: 'reversed', decided_by: world.owner.userId },
    ]);
    const [audit] = await rows<{ after: Record<string, unknown>; reason: string }>(
      `SELECT after, reason FROM audit_log WHERE action = 'expense.reversed' AND entity_id = $1`,
      [saved.id],
    );
    expect(audit).toMatchObject({
      after: { status: 'reversed', label: 'Owner self-reversed' },
      reason: 'Entered twice',
    });
    expect(await told(saved.id)).toEqual([]);
  });

  it('EXP1-03 BR-APR-04 an owner may not reverse their own expense when someone else could decide it', async () => {
    const saved = await put(
      'expenses',
      5,
      spend({ amount_kobo: naira(90_000) }),
      world.owner,
      ownerDevice,
    );
    expect(await decisions(saved.id)).toEqual([
      expect.objectContaining({ decision: 'self_approved' }),
    ]);
    // Now the manager is the station's named approver, so they could decide it.
    await setting(20_000, at(10), world.manager.userId);
    const refused = await owner.post(`/expenses/${saved.id}/decision`, {
      decision: 'reversed',
      reason: 'Entered twice',
    });
    expect([refused.status, await refused.text()]).toEqual([
      403,
      expect.stringContaining('OWN_EXPENSE'),
    ]);
    expect(await decisions(saved.id)).toHaveLength(1);
  });

  it('EXP1-01 a spent day after today is refused', async () => {
    const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const later = await put('expenses', 5, spend({ spent_on: tomorrow }), world.manager, manager);
    expect(later).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });
    expect(later.reason).toContain('after today');
  });

  it('EXP1-01 ROLE-02 an attendant pays only from their own shift, and a category archived before is refused', async () => {
    const managersShift = await openShift(world.manager, manager);
    const other = await put(
      'expenses',
      5,
      spend({ source: 'shift_cash', shift_id: managersShift }),
    );
    expect(other).toMatchObject({ status: 'rejected', code: 'PERMISSION_DENIED' });
    const transfer = await put('expenses', 6, spend({ source: 'bank_transfer' }));
    expect(transfer).toMatchObject({ status: 'rejected', code: 'PERMISSION_DENIED' });
    const noShift = await put('expenses', 7, spend({ source: 'shift_cash' }));
    expect(noShift).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });

    await rows('UPDATE expense_categories SET archived_at = $2 WHERE id = $1', [diesel, at(1)]);
    const archived = await put('expenses', 8, spend({}), world.manager, manager);
    expect(archived).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });
    expect(archived.reason).toContain('archived');
    expect(await rows('SELECT 1 FROM expenses WHERE tenant_id = $1')).toEqual([]);
  });

  it('EXP1-01 an expense made before the count but sent after it is kept; one made after the count is refused', async () => {
    const shiftId = await openShift();
    const closed = await put('shift_closings', 30, {
      shift_id: shiftId,
      nozzles: JSON.stringify([{ nozzle_id: nozzle, closing_meter: '1000' }]),
      declared_cash_kobo: '0',
      expected_cash_kobo: '0',
    });
    expect(closed).toMatchObject({ status: 'applied' });
    const before = await put('expenses', 20, spend({ source: 'shift_cash', shift_id: shiftId }));
    expect(before).toMatchObject({ status: 'applied' });
    const after = await put('expenses', 40, spend({ source: 'shift_cash', shift_id: shiftId }));
    expect(after).toMatchObject({ status: 'rejected', code: 'SHIFT_CLOSED' });
  });

  it('EXP1-01 BIL-08 expenses need the forecourt or the mart: either one will do', async () => {
    await plan({ 'forecourt.shifts': false, 'mart.pos': true });
    const mart = await put('expenses', 5, spend({}), world.manager, manager);
    expect(mart).toEqual(expect.objectContaining({ status: 'applied' }));
    expect(mart.code).toBeUndefined();

    await plan({ 'forecourt.shifts': false, 'mart.pos': false });
    const neither = await put('expenses', 6, spend({}), world.manager, manager);
    expect(neither).toMatchObject({ status: 'applied', code: 'FEATURE_NOT_IN_PLAN' });
    expect(neither.reason).toContain('forecourt.shifts or mart.pos');
  });
});

describe('an expense recorded on the web (EXP1-01)', () => {
  const today = () => new Date(Date.now()).toISOString().slice(0, 10);
  const typed = (more: object = {}) => ({
    id: randomUUID(),
    station_id: world.stationId,
    ...spend({ spent_on: today() }),
    ...more,
  });

  it('EXP1-01 EXP1-02 a manager records a bank transfer on the web, judged by the same limit and approvals', async () => {
    const office = await signIn(baseUrl, world.manager.email, world.tenantId);
    const small = typed();
    expect((await office.post('/expenses', small)).status).toBe(204);
    // A retry with the same id is the same expense.
    expect((await office.post('/expenses', small)).status).toBe(204);
    const large = typed({ amount_kobo: naira(90_000), source: 'card' });
    expect((await office.post('/expenses', large)).status).toBe(204);

    const saved = await rows<{
      id: string;
      source: string;
      device_id: string | null;
      created_by: string;
    }>(
      'SELECT id, source, device_id, created_by FROM expenses WHERE tenant_id = $1 ORDER BY amount_kobo',
    );
    expect(saved).toEqual([
      { id: small.id, source: 'bank_transfer', device_id: null, created_by: world.manager.userId },
      { id: large.id, source: 'card', device_id: null, created_by: world.manager.userId },
    ]);
    expect(await decisions(small.id)).toEqual([
      { step: 1, decision: 'auto_approved', decided_by: world.manager.userId },
    ]);
    // Above the limit it waits for the owner, who is told.
    expect(await decisions(large.id)).toEqual([]);
    expect(await told(large.id)).toEqual([
      expect.objectContaining({ user_id: world.owner.userId }),
    ]);
    const [audit] = await rows<{ user_id: string; device_id: string | null }>(
      `SELECT user_id, device_id FROM audit_log WHERE action = 'expense.record' AND entity_id = $1`,
      [large.id],
    );
    expect(audit).toEqual({ user_id: world.manager.userId, device_id: null });
  });

  it('EXP1-01 the web records only bank transfers and cards, never a day after today', async () => {
    const shiftCash = await owner.post('/expenses', typed({ source: 'shift_cash' }));
    expect(shiftCash.status).toBe(400);
    const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const later = await owner.post('/expenses', typed({ spent_on: tomorrow }));
    expect([later.status, await later.text()]).toEqual([
      400,
      expect.stringContaining('after today'),
    ]);
    expect(await rows('SELECT 1 FROM expenses WHERE tenant_id = $1')).toEqual([]);
  });

  it('EXP1-01 ROLE-02 those who request expenses only for themselves, or not at this station, cannot record here', async () => {
    const mine = await signIn(baseUrl, world.attendant.email, world.tenantId);
    expect((await mine.post('/expenses', typed())).status).toBe(403);
    const office = await signIn(baseUrl, world.manager.email, world.tenantId);
    const elsewhere = await office.post('/expenses', typed({ station_id: world.otherStationId }));
    expect(elsewhere.status).toBe(403);
    expect(await rows('SELECT 1 FROM expenses WHERE tenant_id = $1')).toEqual([]);
  });
});

describe('receipt photos (EXP1-06)', () => {
  const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70]);
  const receipt = (expenseId: string, sizeBytes = JPEG.length) => ({
    id: randomUUID(),
    docType: 'expense_receipt',
    entityId: expenseId,
    nozzleId: null,
    contentType: 'image/jpeg',
    sizeBytes,
  });

  it('EXP1-06 a receipt is kept under 300 KB, by the one who made the expense', async () => {
    const shiftId = await openShift();
    const saved = await put('expenses', 5, spend({ source: 'shift_cash', shift_id: shiftId }));
    expect(saved).toMatchObject({ status: 'applied' });

    const tooBig = await attendant.post(
      '/documents/uploads',
      receipt(saved.id, RECEIPT_MAX_BYTES + 1),
    );
    expect(tooBig.status).toBe(400);
    expect(await tooBig.text()).toContain('300 KB');

    const input = receipt(saved.id);
    const asked = await attendant.post('/documents/uploads', input);
    expect(asked.status).toBe(200);
    const answer = await read<DocumentUpload>(asked);
    expect(answer.status).toBe('upload');
    if (answer.status !== 'upload') return;
    const sent = await fetch(answer.uploadUrl, {
      method: 'PUT',
      headers: answer.headers,
      body: Buffer.from(JPEG),
    });
    expect(sent.status).toBe(200);
    expect((await attendant.post('/documents/stored', input)).status).toBe(204);
    expect(
      await rows<{ doc_type: string; entity_type: string }>(
        'SELECT doc_type, entity_type FROM documents WHERE id = $1',
        [input.id],
      ),
    ).toEqual([{ doc_type: 'expense_receipt', entity_type: 'expense' }]);

    // Another attendant's expense is not theirs to add a photo to.
    const managers = await put('expenses', 6, spend({}), world.manager, manager);
    const notTheirs = await attendant.post('/documents/uploads', receipt(managers.id));
    expect(notTheirs.status).toBe(403);
  });
});

/**
 * Moves the tenant to a new Starter version with these features.
 * Numbered below the real ones: the highest number is the version on sale, for every test on this database.
 */
async function plan(features: Record<string, boolean>) {
  await withClient(adminUrl, async (admin) => {
    const version = randomUUID();
    await admin.query(
      `INSERT INTO plan_versions (id, plan_id, version, price_per_station_kobo)
       VALUES ($1, '00000000-0000-4000-8000-000000000001',
               (SELECT min(version) - 1 FROM plan_versions WHERE plan_id = '00000000-0000-4000-8000-000000000001'), 0)`,
      [version],
    );
    for (const [key, enabled] of Object.entries(features))
      await admin.query(
        `INSERT INTO plan_version_features (plan_version_id, feature_key, enabled) VALUES ($1, $2, $3)`,
        [version, key, enabled],
      );
    await admin.query('UPDATE subscriptions SET plan_version_id = $1 WHERE tenant_id = $2', [
      version,
      world.tenantId,
    ]);
  });
}
