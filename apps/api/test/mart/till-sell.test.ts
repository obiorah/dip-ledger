// POS-01 to POS-05, POS-08, POS-14, INV-01, BR-MRT-02, BR-MRT-06: tills and sales uploaded by a device.
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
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
let cashier: ApiClient;
let water: string;
let bread: string;
let crate: string;
let stationCode: string;
let deviceCode: number;

const MINUTE = 60_000;
const start = Date.now() - 60 * MINUTE;
const at = (minutes: number) => new Date(start + minutes * MINUTE);

const read = async <T>(response: Response) => (await response.json()) as T;
const rows = <T extends object>(text: string, values: unknown[] = [world.tenantId]) =>
  withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);
async function made(path: string, body: object) {
  const response = await owner.post(path, body);
  if (response.status !== 201) throw new Error(`${response.status} ${await response.text()}`);
  return (await read<{ id: string }>(response)).id;
}

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
});
afterAll(() => app?.close());

beforeEach(async () => {
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  // The attendant also sells at the mart till here (ROLE-02: roles add up).
  await rows(
    `INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
     VALUES ($1, $2, 'mart_cashier', $3, now() - interval '30 days')`,
    [world.tenantId, world.attendant.membershipId, world.stationId],
  );
  cashier = await deviceClient(baseUrl, world, world.attendant);
  water = await made('/catalogue', {
    name: 'Eva water 75cl',
    unit: 'bottle',
    barcodes: ['6151100000011'],
    packs: [{ name: 'Pack of 12', factorMilli: '12000' }],
    vatStatus: 'standard',
  });
  bread = await made('/catalogue', { name: 'Agege bread', unit: 'loaf', vatStatus: 'zero_rated' });
  crate = (
    await rows<{ id: string }>('SELECT id FROM product_units WHERE product_id = $1', [water])
  )[0]!.id;
  await rows(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
     VALUES ($1, $2, 107500, $4, $5), ($1, $3, 120000, $4, $5)`,
    [world.tenantId, water, bread, new Date(start - 86_400_000), world.owner.userId],
  );
  const [codes] = await rows<{ station: string; device: number }>(
    `SELECT s.code AS station, d.code AS device FROM devices d JOIN stations s ON s.id = d.station_id
      WHERE d.id = $1`,
    [world.device.id],
  );
  stationCode = codes!.station;
  deviceCode = codes!.device;
});

interface Result {
  status: string;
  code?: string;
  reason?: string;
}
/** Uploads one record as if `person` made it on the device at that minute. Gives its id and outcome. */
async function put(
  table: string,
  minute: number,
  data: object,
  person: Person = world.attendant,
  from = cashier,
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

const openTill = async (minute = 0, float = '500000') => {
  const till = await put('till_sessions', minute, {
    cashier_id: world.attendant.userId,
    opening_float_kobo: float,
  });
  expect(till).toMatchObject({ status: 'applied' });
  return till.id;
};

const line = (productId: string, quantity: string, price: string, more: object = {}) => ({
  id: randomUUID(),
  product_id: productId,
  unit_id: null,
  quantity_milli: quantity,
  unit_price_kobo: price,
  price_source: 'retail',
  line_discount_kobo: '0',
  ...more,
});
const cash = (amount: string, tendered = amount) => ({
  id: randomUUID(),
  method: 'cash',
  amount_kobo: amount,
  tendered_kobo: tendered,
  reference: null,
});
const sale = (tillId: string, seq: number, lines: object[], payments: object[], total: string) => ({
  till_session_id: tillId,
  receipt_no: `${stationCode}-${deviceCode}-${seq}`,
  receipt_seq: seq,
  sale_discount_kobo: '0',
  total_kobo: total,
  lines: JSON.stringify(lines),
  payments: JSON.stringify(payments),
});

describe('till_sessions', () => {
  it('POS-01 a cashier opens a till with a float; a second one on this device is refused', async () => {
    const tillId = await openTill(0, '500000');
    const [till] = await rows<{ opening_float_kobo: string; cashier_id: string; status: string }>(
      'SELECT opening_float_kobo, cashier_id, status FROM till_sessions WHERE id = $1',
      [tillId],
    );
    expect(till).toEqual({
      opening_float_kobo: '500000',
      cashier_id: world.attendant.userId,
      status: 'open',
    });
    const again = await put('till_sessions', 1, {
      cashier_id: world.attendant.userId,
      opening_float_kobo: '0',
    });
    expect(again).toMatchObject({ status: 'rejected', code: 'TILL_ALREADY_OPEN' });
    const [audit] = await rows<{ count: string }>(
      `SELECT count(*) FROM audit_log WHERE entity_id = $1 AND action = 'till.open'`,
      [tillId],
    );
    expect(audit!.count).toBe('1');
  });

  it('POS-01 a cashier cannot open a till for someone else', async () => {
    const other = await put('till_sessions', 0, {
      cashier_id: world.manager.userId,
      opening_float_kobo: '0',
    });
    expect(other).toMatchObject({ status: 'rejected', code: 'PERMISSION_DENIED' });
  });
});

describe('mart_sales', () => {
  it('POS-02 POS-03 POS-05 BR-MRT-06 INV-01 a sale is stored with its VAT, payments and stock entries', async () => {
    const tillId = await openTill();
    const lines = [line(water, '2000', '107500'), line(bread, '1000', '120000')];
    const payments = [
      {
        id: randomUUID(),
        method: 'card',
        amount_kobo: '200000',
        tendered_kobo: null,
        reference: 'A1',
      },
      cash('135000', '200000'),
    ];
    const done = await put('mart_sales', 5, sale(tillId, 1, lines, payments, '335000'));
    expect(done).toMatchObject({ status: 'applied' });
    const [stored] = await rows<Record<string, string>>(
      `SELECT total_kobo, vat_kobo, gross_kobo, receipt_no, sold_at FROM mart_sales WHERE id = $1`,
      [done.id],
    );
    // 2,150.00 × 7.5 ÷ 107.5 = 150.00 on the water; the bread is zero-rated.
    expect(stored).toMatchObject({
      total_kobo: '335000',
      vat_kobo: '15000',
      gross_kobo: '335000',
      receipt_no: `${stationCode}-${deviceCode}-1`,
    });
    // POS-14: the sale keeps the device's time.
    expect(new Date(stored!.sold_at!).toISOString()).toBe(at(5).toISOString());
    const sold = await rows<Record<string, string>>(
      `SELECT vat_rate_bp, vat_kobo, vat_status, factor_milli, unit_name FROM mart_sale_lines
        WHERE sale_id = $1 ORDER BY line_no`,
      [done.id],
    );
    expect(sold).toEqual([
      {
        vat_rate_bp: 750,
        vat_kobo: '15000',
        vat_status: 'standard',
        factor_milli: '1000',
        unit_name: 'bottle',
      },
      {
        vat_rate_bp: 0,
        vat_kobo: '0',
        vat_status: 'zero_rated',
        factor_milli: '1000',
        unit_name: 'loaf',
      },
    ]);
    const change = await rows<{ change_kobo: string | null }>(
      'SELECT change_kobo FROM mart_sale_payments WHERE sale_id = $1 ORDER BY method',
      [done.id],
    );
    expect(change.map((row) => row.change_kobo)).toEqual([null, '65000']);
    const stock = await rows<{ product_id: string; quantity_milli: string; entry_type: string }>(
      `SELECT product_id, quantity_milli, entry_type FROM stock_ledger WHERE tenant_id = $1
        ORDER BY quantity_milli`,
    );
    expect(stock).toEqual(
      expect.arrayContaining([
        { product_id: water, quantity_milli: '-2000', entry_type: 'sale' },
        { product_id: bread, quantity_milli: '-1000', entry_type: 'sale' },
      ]),
    );
  });

  it('BR-MRT-02 INV-01 a pack takes its factor off the stock in the base unit', async () => {
    const tillId = await openTill();
    const pack = line(water, '1000', '1290000', { unit_id: crate });
    const done = await put('mart_sales', 5, sale(tillId, 1, [pack], [cash('1290000')], '1290000'));
    expect(done).toMatchObject({ status: 'applied' });
    const [stock] = await rows<{ quantity_milli: string }>(
      'SELECT quantity_milli FROM stock_ledger WHERE tenant_id = $1',
    );
    expect(stock!.quantity_milli).toBe('-12000');
  });

  it('INV-01 stock may go below zero: a sale is never refused for it', async () => {
    const tillId = await openTill();
    const many = line(bread, '500000', '120000');
    const done = await put(
      'mart_sales',
      5,
      sale(tillId, 1, [many], [cash('60000000')], '60000000'),
    );
    expect(done).toMatchObject({ status: 'applied' });
  });

  it('POS-05 a sale whose total or payments do not add up is refused, and says why', async () => {
    const tillId = await openTill();
    const lines = [line(bread, '1000', '120000')];
    expect(
      await put('mart_sales', 5, sale(tillId, 1, lines, [cash('120000')], '100000')),
    ).toMatchObject({
      status: 'rejected',
      code: 'TOTAL_MISMATCH',
    });
    expect(
      await put('mart_sales', 6, sale(tillId, 2, lines, [cash('100000')], '120000')),
    ).toMatchObject({
      status: 'rejected',
      code: 'PAYMENTS_MISMATCH',
    });
  });

  it('POS-03 a stale shelf price is kept as charged and flagged', async () => {
    const tillId = await openTill();
    const done = await put(
      'mart_sales',
      5,
      sale(tillId, 1, [line(bread, '1000', '110000')], [cash('110000')], '110000'),
    );
    expect(done).toMatchObject({ status: 'applied', code: 'PRICE_CORRECTED' });
  });

  it('POS-08 a receipt number is used once, and must be this device’s', async () => {
    const tillId = await openTill();
    const lines = [line(bread, '1000', '120000')];
    expect(
      (await put('mart_sales', 5, sale(tillId, 7, lines, [cash('120000')], '120000'))).status,
    ).toBe('applied');
    const lines2 = [line(bread, '1000', '120000')];
    expect(
      await put('mart_sales', 6, sale(tillId, 7, lines2, [cash('120000')], '120000')),
    ).toMatchObject({
      status: 'rejected',
      code: 'RECEIPT_NUMBER_USED',
    });
    const other = {
      ...sale(tillId, 8, [line(bread, '1000', '120000')], [cash('120000')], '120000'),
    };
    other.receipt_no = `${stationCode}-${deviceCode + 1}-8`;
    expect(await put('mart_sales', 7, other)).toMatchObject({
      status: 'rejected',
      code: 'BAD_RECEIPT_NUMBER',
    });
  });

  it('POS-08 two devices at one station make different numbers from the same sequence', async () => {
    const second = randomUUID();
    await rows(
      `INSERT INTO devices (id, tenant_id, station_id, name, secret_hash) VALUES ($2, $1, $3, 'Till 2', 'x')`,
      [world.tenantId, second, world.stationId],
    );
    const codes = await rows<{ code: number }>(
      'SELECT code FROM devices WHERE tenant_id = $1 ORDER BY code',
    );
    expect(new Set(codes.map((row) => row.code)).size).toBe(codes.length);
    const numbers = codes.map((row) => `${stationCode}-${row.code}-1`);
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  it('POS-01 a sale needs an open till of its own', async () => {
    const sold = await put(
      'mart_sales',
      5,
      sale(randomUUID(), 1, [line(bread, '1000', '120000')], [cash('120000')], '120000'),
    );
    expect(sold).toMatchObject({ status: 'rejected', code: 'NOT_FOUND' });
  });

  it('POS-08 the sync token tells the device its code and the last sequence it used', async () => {
    const tillId = await openTill();
    await put(
      'mart_sales',
      5,
      sale(tillId, 4, [line(bread, '1000', '120000')], [cash('120000')], '120000'),
    );
    const token = await read<{ mart?: { deviceCode: number; lastReceiptSeq: number | null } }>(
      await cashier.post('/sync/token', {}),
    );
    expect(token.mart).toMatchObject({ deviceCode, lastReceiptSeq: 4 });
  });
});

describe('barcode_links', () => {
  it('POS-04 one who may change the catalogue links an unknown code; others are refused', async () => {
    const refused = await put('barcode_links', 1, { product_id: bread, code: '9999999999999' });
    expect(refused).toMatchObject({ status: 'rejected', code: 'PERMISSION_DENIED' });
    const ownerDevice = await deviceClient(baseUrl, world, world.owner);
    const linked = await put(
      'barcode_links',
      2,
      { product_id: bread, code: '9999999999999' },
      world.owner,
      ownerDevice,
    );
    expect(linked).toMatchObject({ status: 'applied' });
    const taken = await put(
      'barcode_links',
      3,
      { product_id: water, code: '9999999999999' },
      world.owner,
      ownerDevice,
    );
    expect(taken).toMatchObject({ status: 'rejected', code: 'BARCODE_TAKEN' });
    const codes = await rows<{ code: string }>('SELECT code FROM barcodes WHERE product_id = $1', [
      bread,
    ]);
    expect(codes).toEqual([{ code: '9999999999999' }]);
  });
});
