// SET-10 to SET-13, BR-PRC-01: setting prices, returning to the company price, and the history.
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vitest';
import { withClient } from '@dip-ledger/db/testing';
import { priceInForce, type PriceRecord } from '@dip-ledger/domain';
import { bootApp, createWorld, signIn, type ApiClient, type World } from '../support/world.js';

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;
let world: World;
let owner: ApiClient;
let manager: ApiClient;
let pms: string;

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
});
afterAll(() => app?.close());
beforeEach(async () => {
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  manager = await signIn(baseUrl, world.manager.email, world.tenantId);
  const { products } = await read<{ products: { id: string; presetKey: string }[] }>(
    await owner.get('/products'),
  );
  pms = products.find((product) => product.presetKey === 'PMS')!.id;
});

const read = async <T = { code: string; message: string }>(response: Response) =>
  (await response.json()) as T;
interface PriceJson {
  id: string;
  productId: string;
  unitId: string | null;
  stationId: string | null;
  priceKobo: string;
  effectiveAt: string;
  endsAt: string | null;
}
interface Current {
  maySet: boolean;
  stations: { id: string; mayReturnToCompanyPrice: boolean }[];
  prices: PriceJson[];
}
interface History {
  total: number;
  changes: {
    product: string;
    station: string | null;
    oldPriceKobo: string | null;
    priceKobo: string;
    setBy: string;
    endsAt: string | null;
    endedBy: string | null;
    cancelledAt: string | null;
    cancelledBy: string | null;
  }[];
}

const set = (priceKobo: string, stationIds: string[] | null, more: object = {}) =>
  owner.post('/prices', { productId: pms, stationIds, priceKobo, ...more });
async function ok(response: Promise<Response>) {
  const result = await response;
  if (!result.ok) throw new Error(`${result.status} ${await result.text()}`);
  return result;
}
/** What the station charges at a moment, worked out as every client does. */
async function charged(stationId: string, at = new Date(), api = owner, productId = pms) {
  const { prices } = await read<Current>(await api.get(`/prices?productId=${productId}`));
  const records: PriceRecord[] = prices.map((price) => ({
    ...price,
    priceKobo: BigInt(price.priceKobo),
    effectiveAt: new Date(price.effectiveAt),
    endsAt: price.endsAt ? new Date(price.endsAt) : null,
  }));
  return priceInForce(records, productId, stationId, at)?.priceKobo.toString() ?? null;
}
const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000);
const back = (api: ApiClient, stationId: string, scheduledIds?: string[]) =>
  api.post('/prices/return-to-company', { productId: pms, stationId, scheduledIds });
const cancel = (api: ApiClient, id: string) => api.post(`/prices/${id}/cancel`, {});
async function schedule(priceKobo: string, stationIds: string[] | null, at: Date) {
  const response = await ok(set(priceKobo, stationIds, { effectiveAt: at.toISOString() }));
  return (await read<{ ids: string[] }>(response)).ids;
}
const audited = (action: string) =>
  withClient(adminUrl, async (admin) => {
    const { rows } = await admin.query(
      'SELECT user_id, station_id, before, after FROM audit_log WHERE tenant_id = $1 AND action = $2',
      [world.tenantId, action],
    );
    return rows;
  });

it('SET-10 a company price applies everywhere; a station price applies there instead', async () => {
  await ok(set('95000', null));
  await ok(set('97000', [world.stationId]));
  expect(await charged(world.stationId)).toBe('97000');
  expect(await charged(world.otherStationId)).toBe('95000');
});

it('SET-10 only someone with price.set sets a price', async () => {
  const response = await manager.post('/prices', {
    productId: pms,
    stationIds: [world.stationId],
    priceKobo: '1',
  });
  expect(response.status).toBe(403);
  expect((await read<Current>(await manager.get('/prices'))).maySet).toBe(false);
});

it('SET-10 a price starts now or later, never in the past, and is more than zero', async () => {
  await ok(set('95000', null));
  const at = inHours(5);
  await ok(set('99000', null, { effectiveAt: at.toISOString() }));
  expect(await charged(world.stationId)).toBe('95000');
  expect(await charged(world.stationId, at)).toBe('99000');
  const past = await set('1', null, { effectiveAt: inHours(-1).toISOString() });
  expect([past.status, (await read(past)).code]).toEqual([400, 'PRICE_IN_THE_PAST']);
  expect((await set('0', null)).status).toBe(400);
  expect((await set('95.5', null)).status).toBe(400);
});

it('BR-PRC-01 a second price for the same product, scope and time is refused with a clear message', async () => {
  const effectiveAt = inHours(5).toISOString();
  await ok(set('95000', null, { effectiveAt }));
  await ok(set('96000', [world.stationId], { effectiveAt }));

  const company = await set('99000', null, { effectiveAt });
  expect(company.status).toBe(409);
  expect(await read(company)).toEqual({
    code: 'PRICE_TIE',
    message:
      'PMS (petrol) already has a price for the company starting at that time. Choose another time.',
  });
  // One tied station refuses the whole change, and names the station.
  const both = await set('99000', [world.stationId, world.otherStationId], { effectiveAt });
  expect(both.status).toBe(409);
  expect((await read(both)).message).toContain('a price for Main starting at that time');
  expect(await charged(world.otherStationId, new Date(effectiveAt))).toBe('95000');

  // Two people at the same moment: one is refused too.
  const later = inHours(9).toISOString();
  const race = await Promise.all(
    ['1', '2', '3'].map((kobo) => set(kobo, null, { effectiveAt: later })),
  );
  expect(race.map((response) => response.status).sort()).toEqual([201, 409, 409]);
});

it('SET-11 one price goes to the chosen stations at one time', async () => {
  await ok(set('95000', null));
  const effectiveAt = inHours(2).toISOString();
  await ok(set('98000', [world.stationId, world.otherStationId], { effectiveAt }));
  for (const stationId of [world.stationId, world.otherStationId]) {
    expect(await charged(stationId)).toBe('95000');
    expect(await charged(stationId, new Date(effectiveAt))).toBe('98000');
  }
  expect((await set('1', [])).status).toBe(400);
});

it('SET-10 BR-PRC-01 a station price with an end time gives way to the company price then', async () => {
  await ok(set('95000', null));
  const end = inHours(3);
  await ok(set('97000', [world.stationId], { endsAt: end.toISOString() }));
  expect(await charged(world.stationId)).toBe('97000');
  expect(await charged(world.stationId, end)).toBe('95000');
  // Only a station price ends, and after it starts.
  expect((await set('1', null, { endsAt: end.toISOString() })).status).toBe(400);
  expect(
    (
      await set('1', [world.stationId], {
        effectiveAt: inHours(5).toISOString(),
        endsAt: end.toISOString(),
      })
    ).status,
  ).toBe(400);
});

it('SET-10 a manager returns their station to the company price now', async () => {
  await ok(set('95000', null));
  await ok(set('97000', [world.stationId, world.otherStationId]));
  const current = await read<Current>(await manager.get('/prices'));
  expect(current.stations).toMatchObject([{ id: world.stationId, mayReturnToCompanyPrice: true }]);

  const response = await back(manager, world.stationId);
  expect([response.status, await read(response)]).toEqual([200, { priceKobo: '95000' }]);
  expect(await charged(world.stationId)).toBe('95000');
  expect(await charged(world.otherStationId)).toBe('97000');

  // Not at someone else's station, and not twice.
  expect((await back(manager, world.otherStationId)).status).toBe(404);
  const twice = await back(manager, world.stationId);
  expect([twice.status, (await read(twice)).code]).toEqual([409, 'NO_STATION_PRICE']);

  const audit = await withClient(adminUrl, (admin) =>
    admin.query(
      `SELECT user_id, station_id, before, after FROM audit_log
        WHERE tenant_id = $1 AND action = 'price.return_to_company'`,
      [world.tenantId],
    ),
  );
  expect(audit.rows).toMatchObject([
    {
      user_id: world.manager.userId,
      station_id: world.stationId,
      before: { priceKobo: '97000' },
      after: { priceKobo: '95000' },
    },
  ]);
});

it('SET-10 a station is not returned to a company price that does not exist', async () => {
  await ok(set('97000', [world.stationId]));
  const response = await back(manager, world.stationId);
  expect([response.status, (await read(response)).code]).toEqual([409, 'NO_COMPANY_PRICE']);
  expect(await charged(world.stationId)).toBe('97000');
});

it('SET-10 a scheduled price is cancelled before it starts, with who and when; a new one corrects it', async () => {
  await ok(set('95000', null));
  const at = inHours(5);
  const [id] = await schedule('9900', null, at);
  expect((await cancel(manager, id!)).status).toBe(403);
  expect((await cancel(owner, id!)).status).toBe(204);
  expect(await charged(world.stationId, at)).toBe('95000');

  // The same time is free again, and the correction replaces the price before the mistake.
  const [corrected] = await schedule('99000', null, at);
  expect(await charged(world.stationId, at)).toBe('99000');
  const { changes } = await read<History>(await owner.get('/prices/history'));
  expect(changes).toHaveLength(3);
  expect(changes.find((change) => change.priceKobo === '9900')).toMatchObject({
    cancelledAt: expect.any(String),
    cancelledBy: world.owner.name,
  });
  expect(changes.find((change) => change.priceKobo === '99000')).toMatchObject({
    oldPriceKobo: '95000',
    cancelledBy: null,
  });
  const csv = await (await owner.get('/prices/history?format=csv')).text();
  expect(csv.split('\r\n')[0]).toContain('Cancelled (Lagos time),Cancelled by');

  const twice = await cancel(owner, id!);
  expect([twice.status, (await read(twice)).code]).toEqual([409, 'PRICE_CANCELLED']);
  expect(await audited('price.cancel')).toMatchObject([
    { user_id: world.owner.userId, before: { priceId: id, priceKobo: '9900' } },
  ]);

  // Two people at once: the price is cancelled, and recorded, once.
  const race = await Promise.all([cancel(owner, corrected!), cancel(owner, corrected!)]);
  expect(race.map((response) => response.status).sort()).toEqual([204, 409]);
});

it('SET-10 a station manager cancels one scheduled price of their own station, never a company price (ADR 0007)', async () => {
  await ok(set('95000', null));
  const at = inHours(5);
  const [company] = await schedule('99000', null, at);
  const [own] = await schedule('98000', [world.stationId], at);
  const [other] = await schedule('97000', [world.otherStationId], at);
  await schedule('98500', [world.stationId], inHours(8));

  const refused = await cancel(manager, company!);
  expect([refused.status, (await read(refused)).code]).toEqual([403, 'PERMISSION_DENIED']);
  expect([403, 404]).toContain((await cancel(manager, other!)).status);
  expect((await cancel(manager, own!)).status).toBe(204);

  // Only the one chosen: the station's later price and the others stay.
  expect(await charged(world.stationId, at)).toBe('99000');
  expect(await charged(world.stationId, inHours(9))).toBe('98500');
  expect(await charged(world.otherStationId, at)).toBe('97000');
  expect(await audited('price.cancel')).toMatchObject([
    {
      user_id: world.manager.userId,
      station_id: world.stationId,
      before: { priceId: own, priceKobo: '98000' },
    },
  ]);
});

it('SET-10 a price that has started can’t be cancelled, by the API or the database role', async () => {
  const response = await ok(set('95000', null));
  const id = (await read<{ ids: string[] }>(response)).ids[0]!;
  const refused = await cancel(owner, id);
  expect([refused.status, (await read(refused)).code]).toEqual([409, 'PRICE_STARTED']);

  const [scheduled] = await schedule('99000', null, inHours(5));
  await ok(cancel(owner, scheduled!));
  for (const [priceId, columns] of [
    [id, 'cancelled_at = now(), cancelled_by = set_by'],
    [scheduled, 'cancelled_at = NULL, cancelled_by = NULL'],
  ])
    await expect(
      withClient(inject('testDatabase').appUrl, async (client) => {
        await client.query("SELECT set_config('app.tenant_id', $1, false)", [world.tenantId]);
        await client.query(`UPDATE prices SET ${columns} WHERE id = $1`, [priceId]);
      }),
    ).rejects.toThrow(/append-only/);
});

it('SET-10 Return to company price cancels the station’s scheduled prices that were confirmed', async () => {
  await ok(set('95000', null));
  await ok(set('97000', [world.stationId]));
  const [mine] = await schedule('98000', [world.stationId], inHours(5));
  const [other] = await schedule('98000', [world.otherStationId], inHours(5));
  const [company] = await schedule('96000', null, inHours(6));

  // Not shown the scheduled price, or shown something else: nothing changes.
  for (const ids of [undefined, [other!], [mine!, company!]]) {
    const refused = await back(manager, world.stationId, ids);
    expect([refused.status, (await read(refused)).code]).toEqual([409, 'SCHEDULED_PRICES_CHANGED']);
  }
  expect(await charged(world.stationId)).toBe('97000');

  await ok(back(manager, world.stationId, [mine!]));
  expect(await charged(world.stationId)).toBe('95000');
  expect(await charged(world.stationId, inHours(5.5))).toBe('95000');
  // The company's scheduled price and the other station's still start.
  expect(await charged(world.stationId, inHours(7))).toBe('96000');
  expect(await charged(world.otherStationId, inHours(5.5))).toBe('98000');
  expect(await audited('price.cancel')).toMatchObject([
    { user_id: world.manager.userId, station_id: world.stationId, before: { priceId: mine } },
  ]);
});

it('SET-10 a station already on the company price can have its scheduled prices cancelled', async () => {
  await ok(set('95000', null));
  const ids = await schedule('98000', [world.stationId], inHours(5));
  await ok(back(manager, world.stationId, ids));
  expect(await charged(world.stationId, inHours(6))).toBe('95000');
  expect(await audited('price.return_to_company')).toEqual([]);
});

it('SET-12 the history shows old and new price, who set it and when; managers see their own', async () => {
  await ok(set('95000', null));
  await ok(set('97000', [world.stationId]));
  await ok(set('96000', [world.otherStationId]));
  await ok(back(manager, world.stationId));

  const all = await read<History>(await owner.get('/prices/history'));
  expect(all.total).toBe(3);
  expect(all.changes.find((change) => change.station === 'Main')).toMatchObject({
    product: 'PMS (petrol)',
    oldPriceKobo: '95000',
    priceKobo: '97000',
    setBy: world.owner.name,
    endedBy: world.manager.name,
  });
  const own = await read<History>(await manager.get('/prices/history'));
  expect(own.changes.map((change) => change.station).sort()).toEqual(['Main', null]);
  expect((await manager.get(`/prices/history?stationId=${world.otherStationId}`)).status).toBe(404);

  const csv = await owner.get(`/prices/history?format=csv&stationId=${world.stationId}`);
  expect(csv.headers.get('content-type')).toContain('text/csv');
  const lines = (await csv.text()).trim().split('\r\n');
  expect(lines).toHaveLength(2);
  expect(lines[1]).toContain('PMS (petrol),litre,Main,');
  expect(lines[1]).toContain('970.00');
});

it('SET-12 the history and its export show when a price starts and when it was set', async () => {
  const effectiveAt = new Date(Math.ceil(Date.now() / 60_000) * 60_000 + 24 * 3_600_000);
  const before = Date.now();
  await schedule('98000', [world.stationId], effectiveAt);
  const { changes } = await read<{ changes: { effectiveAt: string; setAt: string }[] }>(
    await owner.get('/prices/history'),
  );
  expect(changes).toHaveLength(1);
  expect(changes[0]!.effectiveAt).toBe(effectiveAt.toISOString());
  const setAt = Date.parse(changes[0]!.setAt);
  expect(setAt).toBeGreaterThanOrEqual(before - 1000);
  expect(setAt).toBeLessThanOrEqual(Date.now() + 1000);

  const csv = await (await owner.get('/prices/history?format=csv')).text();
  const [header, row] = csv
    .trim()
    .split('\r\n')
    .map((each) => each.split(','));
  // One hour ahead of UTC all year.
  const inLagos = (at: Date) =>
    new Date(at.getTime() + 3_600_000).toISOString().slice(0, 16).replace('T', ' ');
  const column = (name: string) => row![header!.indexOf(name)];
  expect(column('Effective (Lagos time)')).toBe(inLagos(effectiveAt));
  expect(column('Set at (Lagos time)')).toBe(inLagos(new Date(setAt)));
});

it('SET-12 a price can’t be edited or removed, even by the database role the API uses', async () => {
  await ok(set('95000', null));
  const { changes } = await read<{ changes: { id: string }[] }>(await owner.get('/prices/history'));
  const id = changes[0]!.id;
  for (const statement of [
    'UPDATE prices SET price_kobo = 1 WHERE id = $1',
    'DELETE FROM prices WHERE id = $1',
  ])
    await expect(
      withClient(inject('testDatabase').appUrl, async (client) => {
        await client.query("SELECT set_config('app.tenant_id', $1, false)", [world.tenantId]);
        await client.query(statement, [id]);
      }),
    ).rejects.toThrow(/permission denied/);
});

it('SET-13 a mart item is priced by unit and pack, with a station price instead of the company’s', async () => {
  const response = await owner.post('/catalogue', {
    name: 'Coke',
    unit: 'bottle',
    packs: [{ name: 'Crate', factorMilli: '24000' }],
  });
  const { id } = await read<{ id: string }>(response);
  const item = await read<{ packs: { id: string }[] }>(await owner.get(`/catalogue/${id}`));
  const price = (body: object) => ok(owner.post('/prices', { productId: id, ...body }));
  await price({ stationIds: null, priceKobo: '50000' });
  await price({ stationIds: [world.stationId], priceKobo: '55000' });
  await price({ stationIds: null, priceKobo: '1100000', unitId: item.packs[0]!.id });
  expect(await charged(world.stationId, new Date(), owner, id)).toBe('55000');
  expect(await charged(world.otherStationId, new Date(), owner, id)).toBe('50000');
  // Another product's pack.
  const wrong = await set('1', null, { unitId: item.packs[0]!.id });
  expect(wrong.status).toBe(404);
});
