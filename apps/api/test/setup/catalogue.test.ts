// SET-02, SET-07 to SET-09, SET-14: fuel products, the mart catalogue and its import.
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vitest';
import { withClient } from '@dip-ledger/db/testing';
import { plainNumber, readRows, writeXlsx } from '../../src/setup/spreadsheet.js';
import { bootApp, createWorld, signIn, type ApiClient, type World } from '../support/world.js';

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;
let world: World;
let owner: ApiClient;
let manager: ApiClient;

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
});
afterAll(() => app?.close());
beforeEach(async () => {
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  manager = await signIn(baseUrl, world.manager.email, world.tenantId);
});

const read = async <T = { code: string; message: string }>(response: Response) =>
  (await response.json()) as T;
async function made(response: Response): Promise<string> {
  if (response.status !== 201) throw new Error(`${response.status} ${await response.text()}`);
  return (await read<{ id: string }>(response)).id;
}
interface Fuel {
  products: { id: string; name: string; unit: string; presetKey: string; archived: boolean }[];
}
interface List {
  total: number;
  items: { id: string; name: string }[];
}
interface Options {
  categories: { id: string; name: string; archived: boolean }[];
  customFields: { id: string; name: string; archived: boolean }[];
  starterCategories: { key: string; name: string; loaded: boolean }[];
}
interface Checked {
  items: number;
  problemCount: number;
  problems: { row: number; column: string; message: string }[];
}
const csv = (text: string) => new TextEncoder().encode(text);

async function count(table: string): Promise<number> {
  return withClient(adminUrl, async (admin) => {
    const result = await admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`,
      [world.tenantId],
    );
    return result.rows[0]!.n;
  });
}

it('SET-02 a new business has PMS, AGO, DPK and LPG, and the owner renames, deactivates and adds', async () => {
  const { products } = await read<Fuel>(await owner.get('/products'));
  expect(products.map((p) => [p.presetKey, p.unit])).toEqual(
    expect.arrayContaining([
      ['PMS', 'litre'],
      ['AGO', 'litre'],
      ['DPK', 'litre'],
      ['LPG', 'kg'],
    ]),
  );
  const pms = products.find((p) => p.presetKey === 'PMS')!;
  const dpk = products.find((p) => p.presetKey === 'DPK')!;
  expect((await owner.patch(`/products/${pms.id}`, { name: 'Premium petrol' })).status).toBe(204);
  expect((await owner.patch(`/products/${dpk.id}`, { archived: true })).status).toBe(204);
  await made(await owner.post('/products', { name: 'CNG', unit: 'scm' }));
  expect((await owner.post('/products', { name: 'Hydrogen', unit: 'gallon' })).status).toBe(400);
  expect((await owner.post('/products', { name: 'CNG', unit: 'scm' })).status).toBe(409);

  const after = (await read<Fuel>(await owner.get('/products'))).products;
  expect(after.find((p) => p.id === pms.id)).toMatchObject({ name: 'Premium petrol' });
  expect(after.find((p) => p.id === dpk.id)).toMatchObject({ archived: true });
  expect(after.find((p) => p.name === 'CNG')).toMatchObject({ unit: 'scm' });
  expect((await manager.patch(`/products/${pms.id}`, { name: 'X' })).status).toBe(403);
});

it('SET-14 a fuel product still in a tank can’t be deactivated', async () => {
  const pms = (await read<Fuel>(await owner.get('/products'))).products[0]!;
  await made(
    await owner.post(`/stations/${world.stationId}/tanks`, {
      name: 'Tank 1',
      productId: pms.id,
      capacityMilli: '1000000',
    }),
  );
  const response = await owner.patch(`/products/${pms.id}`, { archived: true });
  expect(response.status).toBe(409);
  expect((await read(response)).message).toContain('Tank 1 at Main');
});

it('SET-07 an item keeps every detail, and later changes leave the rest alone', async () => {
  const categoryId = await made(await owner.post('/catalogue/categories', { name: 'Lubricants' }));
  const fieldId = await made(await owner.post('/catalogue/custom-fields', { name: 'Shelf' }));
  const item = {
    name: 'Engine oil',
    categoryId,
    brand: 'Total',
    sku: 'OIL-1',
    barcodes: ['6001234567890', '6001234567891'],
    unit: 'bottle',
    packs: [{ name: 'Carton', factorMilli: '12000' }],
    variants: [
      { size: '1L', grade: '20W-50', colour: null },
      { size: '4L', grade: '20W-50', colour: null },
    ],
    vatStatus: 'standard',
    trackExpiry: true,
    forecourt: true,
    reorderLevels: [{ stationId: world.stationId, levelMilli: '24000' }],
    customFields: { [fieldId]: 'A3' },
  };
  const id = await made(await owner.post('/catalogue', item));
  const full = await read<Record<string, unknown>>(await owner.get(`/catalogue/${id}`));
  expect(full).toMatchObject({
    ...item,
    packs: [{ name: 'Carton', factorMilli: '12000' }],
    archived: false,
  });

  expect(
    (
      await owner.patch(`/catalogue/${id}`, {
        barcodes: ['6001234567891', '7'],
        packs: [{ name: 'Tray', factorMilli: '6000' }],
        variants: [{ size: '4L', grade: '20W-50' }],
      })
    ).status,
  ).toBe(204);
  expect(await read(await owner.get(`/catalogue/${id}`))).toMatchObject({
    brand: 'Total',
    barcodes: ['6001234567891', '7'],
    packs: [{ name: 'Tray', factorMilli: '6000' }],
    variants: [{ size: '4L', grade: '20W-50', colour: null }],
    customFields: { [fieldId]: 'A3' },
  });
  // The carton was archived, not removed, and comes back only at the same size.
  const resized = await owner.patch(`/catalogue/${id}`, {
    packs: [{ name: 'Carton', factorMilli: '24000' }],
  });
  expect((await read(resized)).code).toBe('FIXED_FACTOR');
  // The base unit can't change.
  expect((await owner.patch(`/catalogue/${id}`, { unit: 'litre' })).status).toBe(400);
});

it('SET-07 a barcode or SKU belongs to one item', async () => {
  await made(
    await owner.post('/catalogue', { name: 'A', unit: 'piece', sku: 'S1', barcodes: ['111'] }),
  );
  const barcode = await owner.post('/catalogue', { name: 'B', unit: 'piece', barcodes: ['111'] });
  expect(barcode.status).toBe(409);
  expect((await read(barcode)).message).toBe('Another item already has one of these barcodes.');
  expect((await owner.post('/catalogue', { name: 'B', unit: 'piece', sku: 'S1' })).status).toBe(
    409,
  );
  // The refused item left nothing behind.
  expect((await read<List>(await owner.get('/catalogue'))).total).toBe(1);
});

it('SET-07 at most 10 custom fields are in use, also when two are added at once', async () => {
  for (let i = 1; i <= 9; i++)
    await made(await owner.post('/catalogue/custom-fields', { name: `Field ${i}` }));
  const both = await Promise.all(
    ['Ten', 'Eleven'].map((name) => owner.post('/catalogue/custom-fields', { name })),
  );
  expect(both.map((response) => response.status).sort()).toEqual([201, 409]);
  const { customFields } = await read<Options>(await owner.get('/catalogue/options'));
  expect((await owner.post('/catalogue/custom-fields', { name: 'Another' })).status).toBe(409);
  await owner.patch(`/catalogue/custom-fields/${customFields[0]!.id}`, { archived: true });
  expect((await owner.post('/catalogue/custom-fields', { name: 'Another' })).status).toBe(201);
  const back = await owner.patch(`/catalogue/custom-fields/${customFields[0]!.id}`, {
    archived: false,
  });
  expect(back.status).toBe(409);
});

it('SET-07 a custom field can’t be named like a column of the import', async () => {
  expect((await owner.post('/catalogue/custom-fields', { name: 'brand' })).status).toBe(409);
});

it('SET-07 the mart catalogue needs the mart in the plan', async () => {
  const starter = await createWorld(adminUrl, { plan: 'starter' });
  const api = await signIn(baseUrl, starter.owner.email, starter.tenantId);
  const response = await api.post('/catalogue', { name: 'Water', unit: 'bottle' });
  const features = await read<{ features: Record<string, boolean> }>(
    await api.get('/entitlements'),
  );
  expect(response.status).toBe(features.features['mart.pos'] ? 201 : 403);
});

it('SET-07 finds items by name, brand, SKU or whole barcode, in pages', async () => {
  for (const [name, sku, code] of [
    ['Coca-Cola 50cl', 'CC50', '111'],
    ['Fanta 50cl', 'FA50', '222'],
    ['100% juice', 'JU', '333'],
  ])
    await made(await owner.post('/catalogue', { name, sku, unit: 'bottle', barcodes: [code] }));
  const find = async (query: string) => {
    const list = await read<List>(await owner.get(`/catalogue?${query}`));
    return [list.total, list.items.map((item) => item.name)];
  };
  expect(await find('q=cola')).toEqual([1, ['Coca-Cola 50cl']]);
  expect(await find('q=222')).toEqual([1, ['Fanta 50cl']]);
  expect(await find('q=fa5')).toEqual([1, ['Fanta 50cl']]);
  expect(await find('q=%25')).toEqual([1, ['100% juice']]);
  expect(await find('limit=1&offset=1')).toEqual([3, ['Coca-Cola 50cl']]);
});

it('SET-09 starter categories are optional, loaded once and renamed freely', async () => {
  const before = await read<Options>(await owner.get('/catalogue/options'));
  expect(before.categories).toEqual([]);
  const keys = before.starterCategories.map((starter) => starter.key);
  expect(await read(await owner.post('/catalogue/categories/starter', { keys }))).toEqual({
    added: keys.length,
  });
  expect(await read(await owner.post('/catalogue/categories/starter', { keys }))).toEqual({
    added: 0,
  });
  const { categories } = await read<Options>(await owner.get('/catalogue/options'));
  expect(
    (await owner.patch(`/catalogue/categories/${categories[0]!.id}`, { name: 'My own' })).status,
  ).toBe(204);
  const same = await owner.post('/catalogue/categories', { name: 'MY OWN' });
  expect(same.status).toBe(409);
});

it('SET-09 only the starter categories the business chooses are loaded', async () => {
  const keys = ['lubricants', 'fmcg'];
  expect(await read(await owner.post('/catalogue/categories/starter', { keys }))).toEqual({
    added: 2,
  });
  const { categories, starterCategories } = await read<Options>(
    await owner.get('/catalogue/options'),
  );
  expect(categories.map((category) => category.name).sort()).toEqual(['FMCG', 'Lubricants']);
  expect(starterCategories.filter((starter) => !starter.loaded).map(({ key }) => key)).toEqual([
    'auto_consumables',
  ]);
});

it('SET-14 an archived item leaves the list and can come back', async () => {
  const id = await made(await owner.post('/catalogue', { name: 'Water', unit: 'bottle' }));
  expect((await owner.request('DELETE', `/catalogue/${id}`)).status).toBe(404);
  await owner.patch(`/catalogue/${id}`, { archived: true });
  expect((await read<List>(await owner.get('/catalogue'))).total).toBe(0);
  expect((await read<List>(await owner.get('/catalogue?archived=true'))).total).toBe(1);
  await owner.patch(`/catalogue/${id}`, { archived: false });
  expect((await read<List>(await owner.get('/catalogue'))).total).toBe(1);
});

it('SET-08 the template lists every column, with the stations and custom fields', async () => {
  await made(await owner.post('/catalogue/custom-fields', { name: 'Shelf' }));
  const response = await owner.get('/catalogue/import/template');
  expect(response.headers.get('content-disposition')).toContain('.xlsx');
  const [headings] = readRows(new Uint8Array(await response.arrayBuffer()));
  expect(headings).toEqual(
    expect.arrayContaining([
      'Name *',
      'Category',
      'Barcodes',
      'Base unit *',
      'Pack units',
      'Shelf',
    ]),
  );
  expect(headings!.filter((heading) => heading.startsWith('Reorder level: '))).toHaveLength(2);
});

it('SET-08 every problem is listed by row and column, and nothing is created', async () => {
  await made(await owner.post('/catalogue', { name: 'Old', unit: 'piece', barcodes: ['999'] }));
  const file = csv(
    [
      'Name,Base unit,Barcodes,VAT status,Pack units',
      'Water,bottle,111,Standard,Carton=12',
      ',bottle,,,',
      'Coke,bottle,999,Maybe,Carton',
      'Fanta,bottle,111,,',
    ].join('\n'),
  );
  const checked = await read<Checked>(await owner.upload('/catalogue/import/check', file));
  expect(checked.problems.map(({ row, column }) => [row, column])).toEqual([
    [3, 'Name'],
    [4, 'Barcodes'],
    [4, 'Pack units'],
    [4, 'VAT status'],
    [5, 'Barcodes'],
  ]);
  const refused = await owner.upload('/catalogue/import', file);
  expect(refused.status).toBe(400);
  expect(await read(refused)).toMatchObject({ code: 'IMPORT_HAS_ERRORS', problemCount: 5 });
  expect((await read<List>(await owner.get('/catalogue'))).total).toBe(1);
});

it('SET-08 checking a clean file creates nothing; importing it creates everything', async () => {
  const fieldId = await made(await owner.post('/catalogue/custom-fields', { name: 'Shelf' }));
  const template = readRows(
    new Uint8Array(await (await owner.get('/catalogue/import/template')).arrayBuffer()),
  );
  const row = (values: Record<string, string>) =>
    template[0]!.map((heading) => values[heading.replace(' *', '')] ?? '');
  const reorder = template[0]!.find((heading) => heading.startsWith('Reorder level: '))!;
  const file = writeXlsx([
    {
      name: 'Items',
      width: 10,
      rows: [
        template[0]!,
        row({
          Name: 'Engine oil <4L> & more',
          Category: 'Lubricants',
          Brand: 'Total',
          SKU: 'OIL-1',
          Barcodes: '0600123456789; 6001234567891',
          'Base unit': 'bottle',
          'Pack units': 'Carton=12',
          Variants: 'size=4L, grade=20W-50',
          'VAT status': 'Zero-rated',
          'Track expiry': 'Yes',
          [reorder]: '24',
          Shelf: 'A3',
        }),
        row({ Name: 'Water', 'Base unit': 'bottle', Category: 'lubricants' }),
      ],
    },
  ]);
  expect(await read<Checked>(await owner.upload('/catalogue/import/check', file))).toMatchObject({
    items: 2,
    problemCount: 0,
  });
  expect((await read<List>(await owner.get('/catalogue'))).total).toBe(0);
  expect(await count('product_categories')).toBe(0);

  const imported = await owner.upload('/catalogue/import', file);
  expect([imported.status, await read(imported)]).toEqual([
    201,
    { created: 2, priced: 0, unpriced: 0 },
  ]);
  const list = await read<List>(await owner.get('/catalogue?q=oil'));
  expect(await read(await owner.get(`/catalogue/${list.items[0]!.id}`))).toMatchObject({
    name: 'Engine oil <4L> & more',
    brand: 'Total',
    barcodes: ['0600123456789', '6001234567891'],
    packs: [{ name: 'Carton', factorMilli: '12000' }],
    variants: [{ size: '4L', grade: '20W-50', colour: null }],
    vatStatus: 'zero_rated',
    trackExpiry: true,
    reorderLevels: [{ levelMilli: '24000' }],
    customFields: { [fieldId]: 'A3' },
  });
  // "Lubricants" and "lubricants" are one category.
  expect(await count('product_categories')).toBe(1);
  // The same file again is all duplicates.
  const again = await read<Checked>(await owner.upload('/catalogue/import/check', file));
  expect(again.problemCount).toBeGreaterThanOrEqual(2);
});

it('SET-08 the price column sets the company price, only for an importer who can set prices', async () => {
  const file = (name: string) =>
    csv(`Name,Base unit,Price (naira)\n${name},bottle,"1,250.50"\n${name} 2,bottle,`);
  const priceOf = async (name: string) => {
    const { items } = await read<List>(await owner.get(`/catalogue?q=${name}`));
    const item = items.find((one) => one.name === name)!;
    const { prices } = await read<{ prices: { priceKobo: string; stationId: string | null }[] }>(
      await owner.get(`/prices?productId=${item.id}`),
    );
    return prices.map(({ priceKobo, stationId }) => ({ priceKobo, stationId }));
  };
  expect(await read(await owner.upload('/catalogue/import', file('Water')))).toEqual({
    created: 2,
    priced: 1,
    unpriced: 0,
  });
  expect(await priceOf('Water')).toEqual([{ priceKobo: '125050', stationId: null }]);
  expect(await priceOf('Water 2')).toEqual([]);

  // An accountant keeps the catalogue but doesn't set prices.
  await withClient(adminUrl, (admin) =>
    admin.query(
      `UPDATE role_assignments SET role = 'accountant', station_id = NULL
        WHERE tenant_id = $1
          AND membership_id = (SELECT id FROM memberships WHERE tenant_id = $1 AND user_id = $2)`,
      [world.tenantId, world.manager.userId],
    ),
  );
  const accountant = await signIn(baseUrl, world.manager.email, world.tenantId);
  expect(
    await read(await accountant.upload('/catalogue/import/check', file('Juice'))),
  ).toMatchObject({
    items: 2,
    problemCount: 0,
    unpricedCount: 1,
    unpriced: [{ row: 2, column: 'Price (naira)' }],
    preview: [{ name: 'Juice', priceKobo: null }, {}],
  });
  expect(await read(await accountant.upload('/catalogue/import', file('Juice')))).toEqual({
    created: 2,
    priced: 0,
    unpriced: 1,
  });
  expect(await priceOf('Juice')).toEqual([]);
});

it('SET-08 3,000 rows are checked and imported well within 60 seconds', async () => {
  const rows = Array.from(
    { length: 3000 },
    (_, i) =>
      `Item ${i},Cat ${i % 20},Brand ${i % 50},SKU-${i},${6_000_000_000_000 + i},piece,Carton=24,${i + 1}.50`,
  );
  const file = csv(
    `Name,Category,Brand,SKU,Barcodes,Base unit,Pack units,Price (naira)\n${rows.join('\n')}`,
  );
  const start = performance.now();
  expect(
    (await read<Checked>(await owner.upload('/catalogue/import/check', file))).problemCount,
  ).toBe(0);
  expect(await read(await owner.upload('/catalogue/import', file))).toEqual({
    created: 3000,
    priced: 3000,
    unpriced: 0,
  });
  expect(performance.now() - start).toBeLessThan(60_000);
  expect(await count('barcodes')).toBe(3000);
}, 90_000);

it('SET-08 a file that is not a spreadsheet, is damaged or is too large is refused clearly', async () => {
  const check = (file: Uint8Array) => owner.upload('/catalogue/import/check', file);
  for (const file of [
    new Uint8Array(),
    new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0]),
    new Uint8Array([0x50, 0x4b, 3, 4, 9, 9, 9]),
  ]) {
    const response = await check(file);
    expect(response.status).toBe(400);
    expect((await read(response)).code).toBe('UNREADABLE_FILE');
  }
  expect((await check(new Uint8Array(5_000_001).fill(65))).status).toBe(413);
});

it('SET-08 numbers read as a spreadsheet shows them', () => {
  expect(
    ['6001234567890', '6.00123456789E12', '12.300000000000001', '0.1', '-4', '1E-3'].map(
      plainNumber,
    ),
  ).toEqual(['6001234567890', '6001234567890', '12.3', '0.1', '-4', '0.001']);
});
