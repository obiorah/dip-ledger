// NFR-02: nothing lost and nothing twice, whatever happens to the phones and to the connection. The same work is done
// each time, with the station app's own code (phone.ts), and what the server has at the end must be the same: to the kobo
// and the millilitre, and every record there once. What needs a real phone is in docs/PHONE-CHECK-NOTHING-LOST.md.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { withClient } from '@dip-ledger/db/testing';
import { sha256 } from '@dip-ledger/db';
import { bootApp, createWorld, signIn, type ApiClient, type World } from '../support/world.js';
import { CUTS, Phone, type Cut } from './phone.js';

/** What a screen writes beside the record itself, to show it until the server's copy comes. The server takes its own. */
const SHOWN_AT: Record<string, string> = {
  shifts: 'opened_at',
  till_sessions: 'opened_at',
  fuel_sales: 'sold_at',
  fuel_sale_voids: 'voided_at',
  mart_sales: 'sold_at',
  mart_sale_voids: 'voided_at',
  mart_returns: 'returned_at',
  goods_receipts: 'received_at',
  expenses: 'made_at',
  till_closings: 'closed_at',
  shift_closings: 'declared_at',
};

const HOUR = 3_600_000;
const FUEL_KOBO = 95_035n;
const WATER_KOBO = 107_535n;

let app: INestApplication;
let baseUrl: string;
const adminUrl = inject('testDatabase').adminUrl;
const query = <T extends object>(text: string, values: unknown[]) =>
  withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
});
afterAll(() => app?.close());

interface Station {
  world: World;
  owner: ApiClient;
  nozzle: string;
  water: string;
  supplier: string;
  diesel: string;
  code: string;
  devices: { device: World['device']; code: number }[];
}

/** A business with a pump, a shop item, and two phones. The attendant works the pump, the manager the shop. */
async function newStation(label: string): Promise<Station> {
  const world = await createWorld(adminUrl, { label });
  const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  const made = async (path: string, body: object) => {
    const response = await owner.post(path, body);
    if (response.status !== 201) throw new Error(`${path}: ${await response.text()}`);
    return ((await response.json()) as { id: string }).id;
  };
  const { products } = (await (await owner.get('/products')).json()) as {
    products: { id: string; presetKey: string }[];
  };
  const pms = products.find((product) => product.presetKey === 'PMS')!.id;
  const tankId = await made(`/stations/${world.stationId}/tanks`, {
    name: 'Tank 1',
    productId: pms,
    capacityMilli: '33000000',
  });
  await made(`/stations/${world.stationId}/pumps`, {
    name: 'Pump 1',
    nozzles: [{ name: 'A', tankId, startingMeter: '1000' }],
  });
  const station = (await (await owner.get(`/stations/${world.stationId}`)).json()) as {
    pumps: { nozzles: { id: string }[] }[];
  };
  const water = await made('/catalogue', { name: 'Water', unit: 'bottle', vatStatus: 'standard' });
  const supplier = await made('/mart/suppliers', {
    name: 'Chivita Distributors',
    contactName: '',
    phone: '',
    email: '',
    address: '',
    paymentTermsDays: 30,
    bankName: '',
    bankAccountNumber: '',
    bankAccountName: '',
  });
  await query(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
     VALUES ($1, $2, $3, now() - interval '20 days', $6), ($1, $4, $5, now() - interval '20 days', $6)`,
    [world.tenantId, pms, FUEL_KOBO, water, WATER_KOBO, world.owner.userId],
  );
  await query(
    `INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
     VALUES ($1, $2, 'mart_cashier', $3, now() - interval '30 days')`,
    [world.tenantId, world.manager.membershipId, world.stationId],
  );
  const [id, secret] = [randomUUID(), randomUUID()];
  await query(
    'INSERT INTO devices (id, tenant_id, station_id, name, secret_hash) VALUES ($1, $2, $3, $4, $5)',
    [id, world.tenantId, world.stationId, 'Second', sha256(secret)],
  );
  const second = { id, secret, credential: `${world.tenantId}.${id}.${secret}` };
  const codes = await query<{ id: string; device: number; station: string }>(
    `SELECT d.id, d.code AS device, s.code AS station
       FROM devices d JOIN stations s ON s.id = d.station_id WHERE d.tenant_id = $1`,
    [world.tenantId],
  );
  const [category] = await query<{ id: string }>(
    `SELECT id FROM expense_categories WHERE tenant_id = $1 AND preset_key = 'generator_diesel'`,
    [world.tenantId],
  );
  return {
    world,
    owner,
    nozzle: station.pumps[0]!.nozzles[0]!.id,
    water,
    supplier,
    diesel: category!.id,
    code: codes[0]!.station,
    devices: [world.device, second].map((device) => ({
      device,
      code: codes.find((each) => each.id === device.id)!.device,
    })),
  };
}

/** What the people wrote down themselves, added up from what they saved and not from any answer. */
interface Sums {
  fuelMilli: bigint;
  fuelKobo: Record<string, bigint>;
  shopKobo: Record<string, bigint>;
  waterMilli: bigint;
  expensesKobo: bigint;
  records: number;
}

/** Everybody who works has signed in on both phones once, as the app needs before it can go offline. */
async function phonesOf(station: Station, count: 1 | 2): Promise<Phone[]> {
  const { attendant, manager } = station.world;
  const phones = station.devices.slice(0, count).map(({ device }) => new Phone(baseUrl, device));
  for (const phone of phones) for (const person of [manager, attendant]) await phone.signIn(person);
  return phones;
}

/**
 * The work of `shifts` shifts of 12 hours without a connection, the last one ended an hour ago: fuel, a shop till, goods
 * that arrive, expenses, voids, a return, and in each shift one void too many, which the server must refuse.
 */
async function work(station: Station, shifts: number, pump: Phone, shop: Phone): Promise<Sums> {
  const { world, nozzle, water } = station;
  const { attendant, manager } = world;
  const shopCode = station.devices.find(({ device }) => device.id === shop.device.id)!.code;
  const length = shifts === 1 ? 8 : 12;
  pump.offline = shop.offline = true;
  const start = Date.now() - (shifts * length + 1) * HOUR;
  const sums: Sums = {
    fuelMilli: 0n,
    fuelKobo: { cash: 0n, card: 0n, transfer: 0n },
    shopKobo: { cash: 0n, card: 0n, transfer: 0n },
    waterMilli: 0n,
    expensesKobo: 0n,
    records: 0,
  };
  const save = (phone: Phone, by: typeof manager, at: Date, table: string, values: object) => {
    sums.records += 1;
    return phone.save(table, { ...values, [SHOWN_AT[table]!]: at.toISOString() }, by, at);
  };
  let meter = 1000_000n;
  let receipt = 0;
  for (let n = 0; n < shifts; n++) {
    const at = (minutes: number) => new Date(start + n * length * HOUR + minutes * 60_000);
    const atPump = (minute: number, table: string, values: object) =>
      save(pump, attendant, at(minute), table, values);
    const inShop = (minute: number, table: string, values: object) =>
      save(shop, manager, at(minute), table, values);
    const reading = () => (Number(meter) / 1000).toFixed(2);

    const opening = reading();
    const shiftId = await atPump(0, 'shifts', {
      attendant_id: attendant.userId,
      mode: 'per_transaction',
      status: 'open',
      nozzles: JSON.stringify([
        { nozzle_id: nozzle, opening_meter: opening, previous_meter: opening },
      ]),
    });
    const tillId = await inShop(1, 'till_sessions', {
      cashier_id: manager.userId,
      opening_float_kobo: '500000',
    });
    // Goods arrive on the phone at the pump, between the sales of the other one: the cost must not depend on who syncs first.
    for (const [minute, cost] of [
      [2, 70_001 + n],
      [120, 80_003 + n],
    ] as const)
      await save(pump, manager, at(minute), 'goods_receipts', {
        supplier_id: station.supplier,
        supplier_invoice_no: `INV-${n}-${minute}`,
        note: '',
        lines: JSON.stringify([
          {
            orderLineId: null,
            productId: water,
            unitId: null,
            quantityMilli: '37000',
            unitCostKobo: String(cost),
            batchNo: '',
            expiresOn: null,
          },
        ]),
      });

    const taken = { cash: 0n, card: 0n, transfer: 0n };
    for (let i = 0; i < 24; i++) {
      const method = (['cash', 'card', 'transfer'] as const)[i % 3]!;
      const quantity = BigInt(200 * (37 + ((i * 53 + n * 17) % 200)));
      const amount = (quantity * FUEL_KOBO) / 1000n;
      const saleId = await atPump(5 + i * 10, 'fuel_sales', {
        shift_id: shiftId,
        nozzle_id: nozzle,
        entered_as: 'litres',
        quantity_milli: String(quantity),
        unit_price_kobo: String(FUEL_KOBO),
        amount_kobo: String(amount),
        method,
      });
      if (i % 11 === 10) {
        // Written down wrongly: voided, and no fuel was sold. The second time the server says it is voided already.
        await atPump(6 + i * 10, 'fuel_sale_voids', { sale_id: saleId, reason: 'wrong_amount' });
        if (i === 10)
          await atPump(7 + i * 10, 'fuel_sale_voids', { sale_id: saleId, reason: 'wrong_amount' });
        continue;
      }
      // The phone goes off and on again in the middle of each shift, and tries to send.
      if (i === 12) {
        await pump.stopped();
        expect(await pump.upload()).toBe(false);
      }
      meter += quantity;
      taken[method] += amount;
      sums.fuelMilli += quantity;
      sums.fuelKobo[method]! += amount;
    }

    const shopTaken = { cash: 0n, card: 0n, transfer: 0n };
    for (let i = 0; i < 16; i++) {
      receipt += 1;
      const method = (['cash', 'card', 'cash', 'transfer'] as const)[i % 4]!;
      const bottles = BigInt(1 + (i % 3));
      const total = bottles * WATER_KOBO;
      const lineId = randomUUID();
      const saleId = await inShop(8 + i * 12, 'mart_sales', {
        till_session_id: tillId,
        receipt_no: `${station.code}-${shopCode}-${receipt}`,
        receipt_seq: receipt,
        sale_discount_kobo: '0',
        total_kobo: String(total),
        lines: JSON.stringify([
          {
            id: lineId,
            product_id: water,
            unit_id: null,
            quantity_milli: String(bottles * 1000n),
            unit_price_kobo: String(WATER_KOBO),
            price_source: 'retail',
            line_discount_kobo: '0',
          },
        ]),
        payments: JSON.stringify([
          {
            id: randomUUID(),
            method,
            amount_kobo: String(total),
            tendered_kobo: method === 'cash' ? String(total) : null,
            reference: null,
          },
        ]),
      });
      if (i === 6) {
        await inShop(9 + i * 12, 'mart_sale_voids', {
          till_session_id: tillId,
          sale_id: saleId,
          reason: 'mistake',
          approved_by: manager.userId,
        });
        continue;
      }
      shopTaken[method] += total;
      sums.shopKobo[method]! += total;
      sums.waterMilli += bottles * 1000n;
      if (i === 8) {
        await inShop(9 + i * 12, 'mart_returns', {
          till_session_id: tillId,
          sale_id: saleId,
          reason: 'faulty',
          refund_method: 'cash',
          refund_kobo: String(WATER_KOBO),
          approved_by: manager.userId,
          lines: JSON.stringify([
            {
              id: randomUUID(),
              sale_line_id: lineId,
              quantity_milli: '1000',
              condition: 'saleable',
            },
          ]),
        });
        shopTaken.cash -= WATER_KOBO;
        sums.shopKobo.cash! -= WATER_KOBO;
        sums.waterMilli -= 1000n;
      }
    }

    const spent = 123_457n + BigInt(n);
    await atPump(200, 'expenses', {
      category_id: station.diesel,
      amount_kobo: String(spent),
      payee: 'Tunde Fuels',
      source: 'shift_cash',
      shift_id: shiftId,
      spent_on: new Date(at(200).getTime() + HOUR).toISOString().slice(0, 10),
      note: 'Generator',
    });
    sums.expensesKobo += spent;
    // Each is a few kobo short, never the same number.
    await inShop(length * 60 - 10, 'till_closings', {
      till_session_id: tillId,
      attempt: 1,
      declared_cash_kobo: String(500_000n + shopTaken.cash - 3n - BigInt(n)),
    });
    const expected = taken.cash - spent;
    await atPump(length * 60 - 5, 'shift_closings', {
      shift_id: shiftId,
      nozzles: JSON.stringify([{ nozzle_id: nozzle, closing_meter: reading() }]),
      declared_cash_kobo: String(expected - 7n - BigInt(n)),
      expected_cash_kobo: String(expected),
      petty_cash_kobo: String(spent),
      expected_sales_kobo: String(taken.cash + taken.card + taken.transfer),
      variance_kobo: String(-7n - BigInt(n)),
      band: 'automatic',
      created_by: attendant.userId,
    });
  }
  pump.offline = shop.offline = false;
  return sums;
}

/** What the server has, without the ids and the times of this run. */
async function onServer({ world, owner }: Station) {
  const of = (text: string) => query<Record<string, unknown>>(text, [world.tenantId]);
  // The stock of the shop is worked out when it is asked for.
  expect((await owner.get(`/mart/stock?stationId=${world.stationId}`)).status).toBe(200);
  return {
    fuel: await of(
      `SELECT method, v.id IS NOT NULL AS voided, count(*)::int AS sales, sum(quantity_milli)::text AS milli,
              sum(amount_kobo)::text AS kobo
         FROM fuel_sales s LEFT JOIN fuel_sale_voids v ON v.sale_id = s.id
        WHERE s.tenant_id = $1 GROUP BY 1, 2 ORDER BY 1, 2`,
    ),
    shifts: await of(
      `SELECT s.status, d.card_kobo, d.transfer_kobo, d.expected_sales_kobo, d.expected_cash_kobo,
              d.petty_cash_kobo, d.declared_cash_kobo, d.variance_kobo, d.band
         FROM shifts s JOIN shift_declarations d ON d.shift_id = s.id
        WHERE s.tenant_id = $1 ORDER BY s.opened_at`,
    ),
    tank: await of(
      `SELECT entry_type, count(*)::int AS entries, sum(quantity_milli)::text AS milli
         FROM tank_ledger WHERE tenant_id = $1 GROUP BY 1 ORDER BY 1`,
    ),
    shop: await of(
      `SELECT p.method, v.id IS NOT NULL AS voided, count(*)::int AS payments, sum(p.amount_kobo)::text AS kobo
         FROM mart_sale_payments p LEFT JOIN mart_sale_voids v ON v.sale_id = p.sale_id
        WHERE p.tenant_id = $1 GROUP BY 1, 2 ORDER BY 1, 2`,
    ),
    returns: await of(
      `SELECT count(*)::int AS returns, sum(refund_kobo)::text AS kobo FROM mart_returns WHERE tenant_id = $1`,
    ),
    tills: await of(
      `SELECT t.status, c.cash_sales_kobo, c.cash_refunds_kobo, c.card_kobo, c.transfer_kobo,
              c.expected_cash_kobo, c.declared_cash_kobo, c.variance_kobo, c.band
         FROM till_sessions t JOIN till_closings c ON c.till_session_id = t.id
        WHERE t.tenant_id = $1 ORDER BY t.opened_at`,
    ),
    goods: await of(
      `SELECT status, count(*)::int AS receipts FROM goods_receipts WHERE tenant_id = $1 GROUP BY 1`,
    ),
    stock: await of(
      `SELECT l.entry_type, count(*)::int AS entries, sum(l.quantity_milli)::text AS milli,
              sum(e.value_kobo)::text AS cost, sum(e.revalued_kobo)::text AS revalued
         FROM stock_ledger l JOIN stock_entry_positions e ON e.entry_id = l.id
        WHERE l.tenant_id = $1 GROUP BY 1 ORDER BY 1`,
    ),
    onHand: await of(
      `SELECT on_hand_milli, average_millikobo, stale FROM stock_positions WHERE tenant_id = $1`,
    ),
    expenses: await of(
      `SELECT count(*)::int AS expenses, sum(amount_kobo)::text AS kobo FROM expenses WHERE tenant_id = $1`,
    ),
    // Each record has its one line in the audit log, in the transaction that saved it.
    audit: await of(
      `SELECT action, count(*)::int AS lines FROM audit_log
        WHERE tenant_id = $1 AND entity_type <> 'test' AND device_id IS NOT NULL AND action NOT LIKE 'auth.%'
          AND action NOT LIKE 'pin.%' GROUP BY 1 ORDER BY 1`,
    ),
    journal: await of(
      `SELECT table_name, status, code, count(*)::int AS changes, count(DISTINCT record_id)::int AS records
         FROM sync_uploads WHERE tenant_id = $1 GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`,
    ),
  };
}
type OnServer = Awaited<ReturnType<typeof onServer>>;

/** The sums of the people against those of the server, and every record accounted for once. */
async function complete(server: OnServer, sums: Sums, shifts: number, phones: Phone[]) {
  const kobo = (rows: Record<string, unknown>[], method: string) =>
    String(rows.find((row) => row.method === method && !row.voided)!.kobo);
  const milli = server.fuel
    .filter((row) => !row.voided)
    .reduce((sum, row) => sum + BigInt(row.milli as string), 0n);
  expect(milli).toBe(sums.fuelMilli);
  for (const method of ['cash', 'card', 'transfer']) {
    expect(kobo(server.fuel, method)).toBe(String(sums.fuelKobo[method]));
    const refunded = method === 'cash' ? BigInt(server.returns[0]!.kobo as string) : 0n;
    expect(BigInt(kobo(server.shop, method)) - refunded).toBe(sums.shopKobo[method]);
  }
  expect(server.expenses).toEqual([{ expenses: shifts, kobo: String(sums.expensesKobo) }]);
  expect(BigInt(server.onHand[0]!.on_hand_milli as string)).toBe(
    BigInt(shifts) * 74_000n - sums.waterMilli,
  );
  expect(server.shifts.map((row) => [row.status, row.variance_kobo])).toEqual(
    Array.from({ length: shifts }, (_, n) => ['closed', String(-7 - n)]),
  );
  expect(server.tills.map((row) => [row.status, row.variance_kobo])).toEqual(
    Array.from({ length: shifts }, (_, n) => ['closed', String(-3 - n)]),
  );

  const journaled = server.journal.reduce((sum, row) => sum + Number(row.changes), 0);
  expect(journaled).toBe(sums.records);
  for (const row of server.journal) expect(row.records).toBe(row.changes);
  const states = await Promise.all(phones.map((phone) => phone.state()));
  expect(states.map(({ pending }) => pending)).toEqual(phones.map(() => 0));
  // What was refused is on the phone for a person to see, once each, with all that was typed.
  const refused = states.flatMap(({ attention }) => attention);
  expect(refused.map(({ table, code }) => [table, code])).toEqual(
    Array.from({ length: shifts }, () => ['fuel_sale_voids', 'ALREADY_VOIDED']),
  );
  expect(new Set(refused.map(({ recordId }) => recordId)).size).toBe(shifts);
  for (const { data } of refused)
    expect(JSON.parse(data)).toMatchObject({ reason: 'wrong_amount' });
}

/** Uploads until nothing is left, as PowerSync tries again by itself. */
async function sync(phone: Phone, cut?: Cut, restart = false): Promise<void> {
  for (let tries = 0; tries < 400; tries++) {
    // Every second try meets the cut, so each batch is cut off once and goes through once.
    if (cut && tries % 2 === 0) phone.cut = cut;
    const through = await phone.upload();
    phone.cut = null;
    if (through && (await phone.state()).pending === 0) return phone.settled();
    if (!through && restart) await phone.stopped();
  }
  throw new Error('The queue never got empty');
}

const SHIFTS = 6;
let undisturbed: OnServer;

it('NFR-02 72 hours without a connection, then a sync: the same totals, and every record once', async () => {
  const station = await newStation('offline-72');
  const [phone] = await phonesOf(station, 1);
  const sums = await work(station, SHIFTS, phone!, phone!);
  expect((await phone!.state()).pending).toBe(sums.records);
  await sync(phone!);
  undisturbed = await onServer(station);
  await complete(undisturbed, sums, SHIFTS, [phone!]);
}, 120_000);

it.each(Object.entries(CUTS))(
  'NFR-02 the app is stopped %s, at every batch',
  async (_name, cut) => {
    const station = await newStation(`stopped-${cut}`);
    const [phone] = await phonesOf(station, 1);
    const sums = await work(station, SHIFTS, phone!, phone!);
    await sync(phone!, cut, true);
    expect(phone!.uploads).toBeGreaterThan(Math.ceil(sums.records / 100));
    const server = await onServer(station);
    await complete(server, sums, SHIFTS, [phone!]);
    expect(server).toEqual(undisturbed);
  },
  120_000,
);

it('NFR-02 DEV-05 every second answer is lost after the server had saved, and the app goes on', async () => {
  const station = await newStation('answers-lost');
  const [phone] = await phonesOf(station, 1);
  const sums = await work(station, SHIFTS, phone!, phone!);
  await sync(phone!, 'saved');
  const server = await onServer(station);
  await complete(server, sums, SHIFTS, [phone!]);
  expect(server).toEqual(undisturbed);
}, 120_000);

it('NFR-02 DEV-06 nobody is signed in when the connection comes back, and an answer is lost', async () => {
  const station = await newStation('signed-out');
  const [phone] = await phonesOf(station, 1);
  const sums = await work(station, SHIFTS, phone!, phone!);
  phone!.cut = 'saved';
  await phone!.uploadSignedOut();
  const server = await onServer(station);
  await complete(server, sums, SHIFTS, [phone!]);
  expect(server).toEqual(undisturbed);
}, 120_000);

it('NFR-02 two devices of a station, offline for 8 hours, sync in either order or at once', async () => {
  const ends: OnServer[] = [];
  for (const order of ['pump first', 'shop first', 'at once']) {
    const station = await newStation(`two-${order.replace(' ', '-')}`);
    const phones = await phonesOf(station, 2);
    const [pump, shop] = phones as [Phone, Phone];
    const sums = await work(station, 1, pump, shop);
    if (order === 'at once') await Promise.all([sync(pump, 'saved'), sync(shop, 'working', true)]);
    else
      for (const phone of order === 'pump first' ? [pump, shop] : [shop, pump]) await sync(phone);
    const server = await onServer(station);
    await complete(server, sums, 1, phones);
    ends.push(server);
  }
  expect(ends[1]).toEqual(ends[0]);
  expect(ends[2]).toEqual(ends[0]);
}, 120_000);

// Which of the two shifts the server takes depends on who syncs first (TODO(PRD-GAP) in shift-opening.service.ts).
it('NFR-02 BR-SHF-01 two devices that both opened the same nozzle: each record is on the server or waits on its phone, once', async () => {
  for (const first of [0, 1]) {
    const station = await newStation(`same-nozzle-${first}`);
    const phones = await phonesOf(station, 2);
    const one = await work(station, 1, phones[0]!, phones[0]!);
    const before = { opened: 0 };
    // The manager opens the same nozzle on the other phone, and sells from it.
    const { world, nozzle } = station;
    const at = (minutes: number) => new Date(Date.now() - 9 * HOUR + minutes * 60_000);
    const save = (minute: number, table: string, values: Record<string, unknown>) => {
      before.opened += 1;
      return phones[1]!.save(
        table,
        { ...values, [SHOWN_AT[table]!]: at(minute).toISOString() },
        world.manager,
        at(minute),
      );
    };
    const shiftId = await save(1, 'shifts', {
      attendant_id: world.manager.userId,
      mode: 'per_transaction',
      nozzles: JSON.stringify([
        { nozzle_id: nozzle, opening_meter: '1000.00', previous_meter: '1000.00' },
      ]),
    });
    for (let i = 0; i < 5; i++)
      await save(5 + i, 'fuel_sales', {
        shift_id: shiftId,
        nozzle_id: nozzle,
        entered_as: 'litres',
        quantity_milli: '200',
        unit_price_kobo: String(FUEL_KOBO),
        amount_kobo: '19007',
        method: 'cash',
      });
    for (const phone of first === 0 ? phones : [...phones].reverse()) await sync(phone, 'saved');

    const made = one.records + before.opened;
    const applied = await query<{ record_id: string }>(
      `SELECT record_id FROM sync_uploads WHERE tenant_id = $1 AND status = 'applied'`,
      [world.tenantId],
    );
    const waiting = (await Promise.all(phones.map((phone) => phone.state()))).flatMap(
      ({ attention }) => attention,
    );
    expect(applied.length + waiting.length).toBe(made);
    const ids = [...applied.map((row) => row.record_id), ...waiting.map((item) => item.recordId)];
    expect(new Set(ids).size).toBe(made);
  }
}, 120_000);
