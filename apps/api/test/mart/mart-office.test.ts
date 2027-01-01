// POS-02, POS-06, POS-11, BR-MRT-04, ROLE-03: the mart in the back office: quick keys, the till's limits,
// the day's tills and a decision on a till's difference.
import { beforeEach, describe, expect, it } from 'vitest';
import type { QuickKeySet, TillDetail, TillSettings, TillSummary } from '@dip-ledger/contracts';
import {
  cash,
  deviceClient,
  line,
  openTill,
  put,
  read,
  rows,
  sale,
  tillWorld,
  type ApiClient,
} from './till-world.js';
import { signIn } from '../support/world.js';

const shared = tillWorld();
let { baseUrl, world, owner, water, bread, crate } = shared;
let manager: ApiClient;
beforeEach(async () => {
  ({ baseUrl, world, owner, water, bread, crate } = shared);
  manager = await signIn(baseUrl, world.manager.email, world.tenantId);
});

const setKeys = (as: ApiClient, keys: object[], stationId = world.stationId) =>
  as.request('PUT', '/mart/quick-keys', { stationId, keys });
const day = () =>
  rows<{ day: string }>(
    'SELECT trading_day::text AS day FROM till_sessions WHERE tenant_id = $1 LIMIT 1',
  );

describe('quick keys', () => {
  it('POS-02 an owner arranges up to 48 keys in pages of 12; a new set replaces the old', async () => {
    const first = await setKeys(owner, [
      { page: 1, position: 1, productId: water, unitId: null },
      { page: 1, position: 2, productId: water, unitId: crate },
      { page: 2, position: 12, productId: bread, unitId: null },
    ]);
    expect(first.status).toBe(200);
    const set = await read<QuickKeySet>(
      await owner.get(`/mart/quick-keys?stationId=${world.stationId}`),
    );
    expect(set.mayEdit).toBe(true);
    expect(set.keys).toEqual([
      expect.objectContaining({
        page: 1,
        position: 1,
        productId: water,
        unitId: null,
        unitName: 'bottle',
      }),
      expect.objectContaining({ page: 1, position: 2, unitId: crate, unitName: 'Pack of 12' }),
      expect.objectContaining({ page: 2, position: 12, productId: bread, name: 'Agege bread' }),
    ]);
    expect(set.items.map((item) => item.name)).toEqual(['Agege bread', 'Eva water 75cl']);
    expect(set.items.find((item) => item.id === water)?.packs).toEqual([
      { id: crate, name: 'Pack of 12' },
    ]);

    expect(
      (await setKeys(owner, [{ page: 1, position: 3, productId: bread, unitId: null }])).status,
    ).toBe(200);
    const [kept] = await rows<{ count: number }>(
      'SELECT count(*)::int AS count FROM quick_keys WHERE tenant_id = $1',
    );
    expect(kept!.count).toBe(1);
    const audits = await rows<{ action: string }>(
      `SELECT action FROM audit_log WHERE tenant_id = $1 AND action = 'mart.quick_keys.set'`,
    );
    expect(audits).toHaveLength(2);

    const many = Array.from({ length: 49 }, (_, index) => ({
      page: Math.floor(index / 12) + 1,
      position: (index % 12) + 1,
      productId: water,
      unitId: null,
    }));
    expect((await setKeys(owner, many)).status).toBe(400);
  });

  it('POS-02 a key is a mart item in use, in its unit or one of its packs, one key to a place', async () => {
    const [fuel] = await rows<{ id: string }>(
      `INSERT INTO products (tenant_id, kind, name, unit, vat_status)
       VALUES ($1, 'fuel', 'Petrol', 'litre', 'standard') RETURNING id`,
    );
    expect(
      (await setKeys(owner, [{ page: 1, position: 1, productId: fuel!.id, unitId: null }])).status,
    ).toBe(400);
    expect(
      (await setKeys(owner, [{ page: 1, position: 1, productId: bread, unitId: crate }])).status,
    ).toBe(400);
    expect(
      (
        await setKeys(owner, [
          { page: 1, position: 1, productId: bread, unitId: null },
          { page: 1, position: 1, productId: water, unitId: null },
        ])
      ).status,
    ).toBe(400);
    expect(
      (await setKeys(owner, [{ page: 5, position: 1, productId: bread, unitId: null }])).status,
    ).toBe(400);
  });

  it('POS-02 a station manager looks at the keys but does not change them', async () => {
    const seen = await read<QuickKeySet>(
      await manager.get(`/mart/quick-keys?stationId=${world.stationId}`),
    );
    expect(seen.mayEdit).toBe(false);
    expect(
      (await setKeys(manager, [{ page: 1, position: 1, productId: bread, unitId: null }])).status,
    ).toBe(403);
    // Not their station: it does not exist for them.
    expect((await manager.get(`/mart/quick-keys?stationId=${world.otherStationId}`)).status).toBe(
      404,
    );
  });
});

describe('till settings', () => {
  it('POS-01 a new business opens its tills with a float of ₦0', async () => {
    const settings = await (await owner.get('/mart/settings')).json();
    expect(settings).toMatchObject({ tillOpeningFloatKobo: '0' });
  });

  it('POS-06 POS-09 BR-MRT-04 an owner sets the till limits apart from the shifts’; a manager may only read them', async () => {
    const before = await read<TillSettings>(await manager.get('/mart/settings'));
    expect(before).toMatchObject({ cashierDiscountLimitBp: 0, cashierReturnLimitKobo: '0' });
    const changed = {
      tillOpeningFloatKobo: '1000000',
      cashierDiscountLimitBp: 500,
      cashierReturnLimitKobo: '200000',
      tillVarianceTier1Kobo: '50000',
      tillVarianceTier2Kobo: '500000',
    };
    expect((await manager.patch('/mart/settings', changed)).status).toBe(403);
    const saved = await owner.patch('/mart/settings', changed);
    expect(saved.status).toBe(200);
    expect(await read<TillSettings>(await owner.get('/mart/settings'))).toEqual(changed);
    const [shiftLimits] = await rows<{ tier1: string }>(
      'SELECT variance_tier1_kobo::text AS tier1 FROM tenants WHERE id = $1',
    );
    expect(shiftLimits!.tier1).not.toBe('50000');
    const [audit] = await rows<{ after: TillSettings }>(
      `SELECT after FROM audit_log WHERE tenant_id = $1 AND action = 'settings.till'`,
    );
    expect(audit!.after).toEqual(changed);
    expect(
      (
        await owner.patch('/mart/settings', {
          ...changed,
          tillVarianceTier1Kobo: '600000',
        })
      ).status,
    ).toBe(400);
  });
});

describe('tills', () => {
  async function countedShort() {
    // Above the till's second limit (₦10,000 by default): only an owner accepts it.
    const tillId = await openTill(0, '2000000');
    expect(
      await put(
        'mart_sales',
        5,
        sale(tillId, 1, [line(water, '1000', '107500')], [cash('107500')], '107500'),
      ),
    ).toMatchObject({ status: 'applied' });
    const counted = await put('till_closings', 30, {
      till_session_id: tillId,
      attempt: 1,
      declared_cash_kobo: '0',
    });
    expect(counted).toMatchObject({ status: 'applied' });
    return { tillId, closingId: counted.id };
  }

  it('POS-11 the day’s tills show their sales and their count; a till that waits shows on any day', async () => {
    const { tillId, closingId } = await countedShort();
    const [{ day: tradingDay } = { day: '' }] = await day();
    const listed = await read<TillSummary[]>(
      await manager.get(`/mart/tills?stationId=${world.stationId}&tradingDay=${tradingDay}`),
    );
    expect(listed).toEqual([
      expect.objectContaining({
        id: tillId,
        status: 'pending_approval',
        sales: 1,
        salesKobo: '107500',
        count: expect.objectContaining({
          id: closingId,
          expectedCashKobo: '2107500',
          declaredCashKobo: '0',
          varianceKobo: '-2107500',
          band: 'owner',
          decision: null,
        }),
      }),
    ]);
    const later = await read<TillSummary[]>(
      await manager.get(`/mart/tills?stationId=${world.stationId}&tradingDay=2099-01-01`),
    );
    expect(later.map((till) => till.id)).toEqual([tillId]);

    const detail = await read<TillDetail>(await manager.get(`/mart/tills/${tillId}`));
    expect(detail.saleRows).toEqual([
      expect.objectContaining({ totalKobo: '107500', methods: ['cash'], voided: false }),
    ]);
    expect(detail.counts).toHaveLength(1);
    expect(detail.returnsKobo).toBe('0');
    expect(
      (await manager.get(`/mart/tills?stationId=${world.otherStationId}&tradingDay=${tradingDay}`))
        .status,
    ).toBe(404);
  });

  it('POS-11 BR-SHF-08 in the back office a manager decides within their limit; above it an owner', async () => {
    const { tillId, closingId } = await countedShort();
    const decide = (as: ApiClient, decision: string) =>
      as.post(`/mart/tills/${tillId}/decision`, {
        closingId,
        decision,
        comment: 'Counted it again',
      });
    const refused = await decide(manager, 'accept');
    expect(refused.status).toBe(403);
    expect(await read<{ code: string }>(refused)).toMatchObject({ code: 'OWNER_REQUIRED' });
    expect((await decide(owner, 'accept')).status).toBe(204);
    const [till] = await rows<{ status: string }>(
      'SELECT status FROM till_sessions WHERE id = $1',
      [tillId],
    );
    expect(till!.status).toBe('closed');
    const [decision] = await rows<{ device_id: string | null; decided_by: string }>(
      'SELECT device_id, decided_by FROM till_decisions WHERE closing_id = $1',
      [closingId],
    );
    expect(decision).toEqual({ device_id: null, decided_by: world.owner.userId });
    expect((await decide(owner, 'recount')).status).toBe(409);
  });

  it('POS-11 ROLE-03 nobody decides their own till in the back office either', async () => {
    await owner.patch('/mart/settings', {
      tillOpeningFloatKobo: '500000',
      cashierDiscountLimitBp: 0,
      cashierReturnLimitKobo: '0',
      tillVarianceTier1Kobo: '100',
      tillVarianceTier2Kobo: '100000000',
    });
    const managerDevice = await deviceClient(baseUrl, world, world.manager);
    const own = await put(
      'till_sessions',
      0,
      { cashier_id: world.manager.userId, opening_float_kobo: '500000' },
      world.manager,
      managerDevice,
    );
    const counted = await put(
      'till_closings',
      30,
      { till_session_id: own.id, attempt: 1, declared_cash_kobo: '499000' },
      world.manager,
      managerDevice,
    );
    expect(counted).toMatchObject({ status: 'applied' });
    const mine = await manager.post(`/mart/tills/${own.id}/decision`, {
      closingId: counted.id,
      decision: 'accept',
      comment: 'Fine',
    });
    expect(mine.status).toBe(403);
    expect(await read<{ code: string }>(mine)).toMatchObject({ code: 'OWN_VARIANCE' });
    expect(
      (
        await owner.post(`/mart/tills/${own.id}/decision`, {
          closingId: counted.id,
          decision: 'recount',
          comment: 'Count it again',
        })
      ).status,
    ).toBe(204);
  });
});
