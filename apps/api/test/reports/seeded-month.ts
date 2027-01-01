// RPT-13, NFR-15: a month of one station's trading, uploaded as its phone would have, with what makes figures
// drift apart: late uploads, reopened shifts, recounts, returns, voids, expenses decided after the count and a price
// change inside a shift. `book` is kept by hand beside the uploads, from what was sold and counted, so a test
// compares every report with it and not only with another report.
import { randomBytes, randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { withClient } from '@dip-ledger/db/testing';
import {
  lineAmountKobo,
  reportDays,
  tradingDayBounds,
  tradingDayOf,
  uuidv7,
} from '@dip-ledger/domain';
import { createWorld, deviceClient, signIn, type ApiClient, type World } from '../support/world.js';

export const MONTH_DAYS = 30;
const DAY_START = '06:00';
const MINUTE = 60_000;

type Method = 'cash' | 'card' | 'transfer';
const METHODS: Method[] = ['cash', 'card', 'transfer'];
const none = () => ({ cash: 0n, card: 0n, transfer: 0n });

/** What one day should come to, by hand. */
export interface BookDay {
  tradingDay: string;
  /** By product, by the meters: thousandths and kobo. */
  fuels: Record<'PMS' | 'AGO' | 'LPG', { soldMilli: bigint; valueKobo: bigint }>;
  testedMilli: bigint;
  fuelPaid: Record<Method, bigint>;
  /** Shop sales less voids, and what was given back, by method. */
  shopPaid: Record<Method, bigint>;
  shopRefunded: Record<Method, bigint>;
  shiftDifferenceKobo: bigint;
  tillDifferenceKobo: bigint;
  cardDifferenceKobo: bigint | null;
  expenses: Record<'approved' | 'pending' | 'rejected', bigint>;
  cashExpensesPaidKobo: bigint;
  toLodgeKobo: bigint;
}

export interface SeededMonth {
  world: World;
  owner: ApiClient;
  managerWeb: ApiClient;
  from: string;
  to: string;
  book: BookDay[];
  products: Record<'PMS' | 'AGO' | 'LPG', string>;
  /** A day whose records all arrived days later, after its figures had been read. */
  lateDay: string;
  /** Uploads the late day's records. */
  arriveLate(): Promise<void>;
}

interface Entry {
  table: string;
  id: string;
  at: Date;
  data: object;
}

const json = async <T>(response: Response) => (await response.json()) as T;

export async function seedMonth(baseUrl: string, adminUrl: string): Promise<SeededMonth> {
  const world = await createWorld(adminUrl);
  const rows = <T extends object>(text: string, values: unknown[]) =>
    withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);
  await rows(
    `INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
     VALUES ($1, $2, 'mart_cashier', $3, now())`,
    [world.tenantId, world.attendant.membershipId, world.stationId],
  );
  await rows(
    `UPDATE role_assignments SET created_at = now() - interval '60 days' WHERE tenant_id = $1`,
    [world.tenantId],
  );
  await rows(`UPDATE tenants SET cashier_return_limit_kobo = 100000000 WHERE id = $1`, [
    world.tenantId,
  ]);
  const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  const managerWeb = await signIn(baseUrl, world.manager.email, world.tenantId);
  const phone = await deviceClient(baseUrl, world, world.attendant);
  const managerPhone = await deviceClient(baseUrl, world, world.manager);
  const made = async (path: string, body: object) => {
    const response = await owner.post(path, body);
    if (response.status !== 201)
      throw new Error(`${path} ${response.status} ${await response.text()}`);
    return (await json<{ id: string }>(response)).id;
  };
  const done = async (response: Response) => {
    if (response.status >= 300)
      throw new Error(`${response.url} ${response.status} ${await response.text()}`);
  };

  // The business: PMS, AGO and LPG (sold per kg, so in no litres), and two shop items, one with a category.
  const list = await json<{ products: { id: string; presetKey: string }[] }>(
    await owner.get('/products'),
  );
  const preset = (key: string) => list.products.find((each) => each.presetKey === key)!.id;
  const products = { PMS: preset('PMS'), AGO: preset('AGO'), LPG: preset('LPG') };
  for (const key of ['PMS', 'AGO', 'LPG'] as const)
    await made(`/stations/${world.stationId}/pumps`, {
      name: `Pump ${key}`,
      nozzles: [
        {
          name: 'A',
          startingMeter: '1000',
          tankId: await made(`/stations/${world.stationId}/tanks`, {
            name: `Tank ${key}`,
            productId: products[key],
            capacityMilli: '90000000',
          }),
        },
      ],
    });
  const station = await json<{ pumps: { name: string; nozzles: { id: string }[] }[] }>(
    await owner.get(`/stations/${world.stationId}`),
  );
  const nozzleOf = (key: string) =>
    station.pumps.find((pump) => pump.name === `Pump ${key}`)!.nozzles[0]!.id;
  const nozzle = { PMS: nozzleOf('PMS'), AGO: nozzleOf('AGO'), LPG: nozzleOf('LPG') };
  const water = await made('/catalogue', {
    name: 'Eva water 75cl',
    unit: 'bottle',
    vatStatus: 'standard',
  });
  const bread = await made('/catalogue', {
    name: 'Agege bread',
    unit: 'loaf',
    vatStatus: 'zero_rated',
  });
  await rows(
    `WITH made AS (INSERT INTO product_categories (tenant_id, name) VALUES ($1, 'Month drinks') RETURNING id)
     UPDATE products SET forecourt = true, category_id = (SELECT id FROM made) WHERE id = $2`,
    [world.tenantId, water],
  );
  const [codes] = await rows<{ station: string; device: number }>(
    `SELECT s.code AS station, d.code AS device FROM devices d JOIN stations s ON s.id = d.station_id
      WHERE d.id = $1`,
    [world.device.id],
  );
  const [category] = await rows<{ id: string }>(
    `SELECT id FROM expense_categories WHERE tenant_id = $1 AND preset_key = 'generator_diesel'`,
    [world.tenantId],
  );

  const today = tradingDayOf(new Date(), DAY_START);
  const back = (count: number) =>
    tradingDayOf(
      new Date(tradingDayBounds(today, DAY_START).from.getTime() - count * 1440 * MINUTE + MINUTE),
      DAY_START,
    );
  const days = reportDays(back(MONTH_DAYS), back(1));
  const dayOf = (index: number) => days[index - 1]!;
  const clock = (index: number, minute: number) =>
    new Date(tradingDayBounds(dayOf(index), DAY_START).from.getTime() + minute * MINUTE);

  const PRICE_DAY = 15;
  const PRICE_MINUTE = 200;
  const price: Record<string, bigint> = { PMS: 95_000n, AGO: 120_050n, LPG: 110_000n };
  for (const [productId, kobo] of [
    [products.PMS, price.PMS],
    [products.AGO, price.AGO],
    [products.LPG, price.LPG],
    [water, 107_500n],
    [bread, 120_000n],
  ] as const)
    await rows(
      `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by) VALUES ($1, $2, $3, $4, $5)`,
      [
        world.tenantId,
        productId,
        kobo,
        new Date(clock(1, 0).getTime() - 86_400_000),
        world.owner.userId,
      ],
    );
  await rows(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by) VALUES ($1, $2, 96075, $3, $4)`,
    [world.tenantId, products.PMS, clock(PRICE_DAY, PRICE_MINUTE), world.owner.userId],
  );

  const send = async (entries: Entry[], person = world.attendant, from = phone) => {
    for (let start = 0; start < entries.length; start += 50) {
      const part = entries.slice(start, start + 50);
      const response = await from.post('/sync/upload', {
        entries: part.map(({ table, id, at, data }) => ({
          opId: randomBytes(8).toString('hex'),
          op: 'PUT',
          table,
          id,
          data,
          createdAt: at.toISOString(),
          createdBy: person.userId,
        })),
      });
      const { results } = await json<{ results: { status: string; code?: string }[] }>(response);
      expect(
        results.flatMap((result, index) =>
          result.status === 'applied' ? [] : [{ table: part[index]!.table, ...result }],
        ),
      ).toEqual([]);
    }
  };

  // Meter readings in hundredths of a litre, as a pump shows them.
  const meter = { PMS: 100_000n, AGO: 100_000n, LPG: 100_000n };
  const shown = (hundredths: bigint) =>
    `${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, '0')}`;
  let receipt = 0;
  const book: BookDay[] = [];
  let heldBack: Entry[] = [];
  /** What is done on the web once the phone's records are in. */
  const later: (() => Promise<void>)[] = [];
  const LATE = 11;

  const shopLine = (productId: string, quantity: bigint, kobo: bigint) => ({
    id: randomUUID(),
    product_id: productId,
    unit_id: null,
    quantity_milli: (quantity * 1000n).toString(),
    unit_price_kobo: kobo.toString(),
    price_source: 'retail',
    line_discount_kobo: '0',
  });
  const pay = (method: Method, kobo: bigint) => ({
    id: randomUUID(),
    method,
    amount_kobo: kobo.toString(),
    tendered_kobo: method === 'cash' ? kobo.toString() : null,
    reference: null,
  });
  let yesterday: { saleId: string; waterLine: string } | null = null;

  for (let index = 1; index <= MONTH_DAYS; index++) {
    const entries: Entry[] = [];
    /** What is done on the web the same day. */
    const atOnce: (() => Promise<void>)[] = [];
    const add = (table: string, minute: number, data: object) => {
      const at = clock(index, minute);
      const id = uuidv7(at.getTime(), randomBytes(10));
      entries.push({ table, id, at, data });
      return id;
    };
    const day: BookDay = {
      tradingDay: dayOf(index),
      fuels: {
        PMS: { soldMilli: 0n, valueKobo: 0n },
        AGO: { soldMilli: 0n, valueKobo: 0n },
        LPG: { soldMilli: 0n, valueKobo: 0n },
      },
      testedMilli: 0n,
      fuelPaid: none(),
      shopPaid: none(),
      shopRefunded: none(),
      shiftDifferenceKobo: 0n,
      tillDifferenceKobo: 0n,
      cardDifferenceKobo: null,
      expenses: { approved: 0n, pending: 0n, rejected: 0n },
      cashExpensesPaidKobo: 0n,
      toLodgeKobo: 0n,
    };
    book.push(day);
    const sell = (key: 'PMS' | 'AGO' | 'LPG', milli: bigint, kobo: bigint) => {
      day.fuels[key].soldMilli += milli;
      day.fuels[key].valueKobo += lineAmountKobo(milli, kobo);
      return lineAmountKobo(milli, kobo);
    };
    const shopSale = (
      till: string,
      minute: number,
      parts: [Method, bigint][],
      waters: bigint,
      loaves: bigint,
    ) => {
      const waterLine = shopLine(water, waters, 107_500n);
      const total = waters * 107_500n + loaves * 120_000n;
      const taken = parts.reduce((sum, [, kobo]) => sum + kobo, 0n);
      expect(taken).toBe(total);
      receipt += 1;
      const saleId = add('mart_sales', minute, {
        till_session_id: till,
        receipt_no: `${codes!.station}-${codes!.device}-${receipt}`,
        receipt_seq: receipt,
        sale_discount_kobo: '0',
        total_kobo: total.toString(),
        lines: JSON.stringify([
          waterLine,
          ...(loaves > 0n ? [shopLine(bread, loaves, 120_000n)] : []),
        ]),
        payments: JSON.stringify(parts.map(([method, kobo]) => pay(method, kobo))),
      });
      for (const [method, kobo] of parts) day.shopPaid[method] += kobo;
      return { saleId, waterLine: waterLine.id };
    };
    const spend = (minute: number, kobo: bigint, source: string, more: object) =>
      add('expenses', minute, {
        category_id: category!.id,
        amount_kobo: kobo.toString(),
        payee: 'Tunde Fuels',
        source,
        spent_on: dayOf(index),
        note: null,
        ...more,
      });

    // ---- The morning shift, sale by sale, on PMS and AGO.
    const morning = add('shifts', 60, {
      attendant_id: world.attendant.userId,
      mode: 'per_transaction',
      nozzles: JSON.stringify(
        (['PMS', 'AGO'] as const).map((key) => ({
          nozzle_id: nozzle[key],
          opening_meter: shown(meter[key]),
          previous_meter: shown(meter[key]),
        })),
      ),
    });
    let sold = 0n;
    const morningPaid = none();
    for (let turn = 0; turn < 4; turn++) {
      const key = turn === 3 ? 'AGO' : 'PMS';
      const minute = 70 + turn * 60;
      // Litres to the hundredth, so the pump's meter can show them.
      const milli = BigInt(112_340 + index * 130 + turn * 1_710);
      const method = METHODS[(index + turn) % 3]!;
      const amount = lineAmountKobo(milli, price[key]!);
      const saleData = {
        shift_id: morning,
        nozzle_id: nozzle[key],
        entered_as: 'litres',
        quantity_milli: milli.toString(),
        unit_price_kobo: price[key]!.toString(),
        amount_kobo: amount.toString(),
        method,
      };
      add('fuel_sales', minute, saleData);
      if (index === 3 && turn === 1) {
        // SHF-06: entered twice, voided at once.
        const twice = add('fuel_sales', minute + 1, saleData);
        add('fuel_sale_voids', minute + 2, { sale_id: twice, reason: 'wrong_amount' });
      }
      meter[key] += milli / 10n;
      morningPaid[method] += amount;
    }
    // BR-SHF-04: the meters are valued whole, not sale by sale; and half a litre of AGO was never entered.
    const pmsMorning = [0, 1, 2].reduce(
      (sum, turn) => sum + BigInt(112_340 + index * 130 + turn * 1_710),
      0n,
    );
    const agoMorning = BigInt(112_340 + index * 130 + 3 * 1_710) + 500n;
    meter.AGO += 50n;
    sold += sell('PMS', pmsMorning, price.PMS!);
    sold += sell('AGO', agoMorning, price.AGO!);
    if (index === PRICE_DAY) {
      // BR-SHF-05: everything above was sold before the change, so the reading at it is the meter now.
      add('shift_price_readings', PRICE_MINUTE + 2, {
        shift_id: morning,
        nozzle_id: nozzle.PMS,
        effective_at: clock(PRICE_DAY, PRICE_MINUTE).toISOString(),
        meter: shown(meter.PMS),
        read_at: clock(index, PRICE_MINUTE + 2).toISOString(),
      });
      price.PMS = 96_075n;
      // 20 litres more at the new price, paid in cash.
      const amount = lineAmountKobo(20_000n, price.PMS);
      add('fuel_sales', 260, {
        shift_id: morning,
        nozzle_id: nozzle.PMS,
        entered_as: 'litres',
        quantity_milli: '20000',
        unit_price_kobo: price.PMS.toString(),
        amount_kobo: amount.toString(),
        method: 'cash',
      });
      meter.PMS += 2_000n;
      sold += sell('PMS', 20_000n, price.PMS);
    }
    day.fuelPaid.card += morningPaid.card;
    day.fuelPaid.transfer += morningPaid.transfer;
    day.fuelPaid.cash += sold - morningPaid.card - morningPaid.transfer;

    // POS-12: on odd days the attendant also sells water from the shift.
    let shopCash = 0n;
    let shopCard = 0n;
    if (index % 2 === 1) {
      const till = add('till_sessions', 62, {
        cashier_id: world.attendant.userId,
        opening_float_kobo: '0',
        shift_id: morning,
      });
      shopSale(till, 64, [['cash', 215_000n]], 2n, 0n);
      shopSale(till, 65, [['card', 107_500n]], 1n, 0n);
      shopCash = 215_000n;
      shopCard = 107_500n;
    }
    // EXP1-03: on some days an expense from the shift's cash; above ₦20,000 it is decided after the count.
    let paidOut = 0n;
    if (index === 4) {
      spend(100, 500_000n, 'shift_cash', { shift_id: morning });
      paidOut = 500_000n;
      day.expenses.approved += 500_000n;
    }
    if (index === 6 || index === 8 || index === 9) {
      const expense = spend(100, 2_500_000n, 'shift_cash', { shift_id: morning });
      if (index === 6) {
        paidOut = 2_500_000n;
        day.expenses.approved += 2_500_000n;
        later.push(async () =>
          done(await owner.post(`/expenses/${expense}/decision`, { decision: 'approved' })),
        );
      } else if (index === 8) {
        // Rejected: unapproved cash out, so the shift stays short by it.
        day.expenses.rejected += 2_500_000n;
        day.shiftDifferenceKobo -= 2_500_000n;
        later.push(async () =>
          done(
            await owner.post(`/expenses/${expense}/decision`, {
              decision: 'rejected',
              reason: 'No receipt',
            }),
          ),
        );
      } else {
        day.expenses.pending += 2_500_000n;
        day.shiftDifferenceKobo -= 2_500_000n;
      }
    }
    const offBy = [0n, -70_000n, 30_000n, -600_000n, 15_050n][index % 5]!;
    const cashIn = sold - morningPaid.card - morningPaid.transfer + shopCash;
    const outOfDrawer = [4, 6, 8, 9].includes(index) ? (index === 4 ? 500_000n : 2_500_000n) : 0n;
    const declared = cashIn - outOfDrawer + offBy;
    const closing = add('shift_closings', 300, {
      shift_id: morning,
      nozzles: JSON.stringify(
        (['PMS', 'AGO'] as const).map((key) => ({
          nozzle_id: nozzle[key],
          closing_meter: shown(meter[key]),
        })),
      ),
      declared_cash_kobo: (index === 5 ? declared - 900_000n : declared).toString(),
      expected_cash_kobo: cashIn.toString(),
    });
    if (index === 5)
      // SHF-12: counted ₦9,000 too little, sent back and counted again by the manager.
      later.push(async () => {
        await done(
          await owner.post(`/shifts/approvals/${closing}/decision`, {
            decision: 'reject',
            comment: 'Count again',
          }),
        );
        await send(
          [
            {
              table: 'shift_declarations',
              id: uuidv7(clock(5, 320).getTime(), randomBytes(10)),
              at: clock(5, 320),
              data: {
                shift_id: morning,
                declared_cash_kobo: declared.toString(),
                expected_cash_kobo: cashIn.toString(),
              },
            },
          ],
          world.manager,
          managerPhone,
        );
      });
    day.shiftDifferenceKobo += offBy;
    day.cashExpensesPaidKobo += paidOut;
    if (index === 13) {
      // SHF-17: closed with AGO read 3 litres short; an owner reopens it and corrects the meter.
      const fixed = [
        {
          nozzleId: nozzle.PMS,
          openingMeter: shown(meter.PMS - pmsMorning / 10n),
          closingMeter: shown(meter.PMS),
        },
        {
          nozzleId: nozzle.AGO,
          openingMeter: shown(meter.AGO - agoMorning / 10n),
          closingMeter: shown(meter.AGO + 300n),
        },
      ];
      meter.AGO += 300n;
      const more =
        lineAmountKobo(agoMorning + 3_000n, price.AGO!) - lineAmountKobo(agoMorning, price.AGO!);
      day.fuels.AGO.soldMilli += 3_000n;
      day.fuels.AGO.valueKobo += more;
      day.fuelPaid.cash += more;
      // The same notes were in the drawer, so it is short by what the meter adds.
      day.shiftDifferenceKobo -= more;
      atOnce.push(async () => {
        await done(
          await owner.post(`/shifts/approvals/${closing}/decision`, {
            decision: 'approve',
            comment: 'Accepted',
          }),
        );
        await done(await owner.post(`/shifts/${morning}/reopen`, { reason: 'AGO meter misread' }));
        await done(
          await owner.post(`/shifts/${morning}/corrections`, {
            nozzles: fixed,
            cardKobo: morningPaid.card.toString(),
            transferKobo: morningPaid.transfer.toString(),
            declaredCashKobo: declared.toString(),
          }),
        );
      });
    }
    if (index === 20)
      // Reopened and not corrected yet: its last closing still counts.
      later.push(async () =>
        done(await owner.post(`/shifts/${morning}/reopen`, { reason: 'To be looked at' })),
      );
    day.toLodgeKobo += declared;

    // ---- The evening shift, entered as totals, on LPG (sold per kg).
    const evening = add('shifts', 400, {
      attendant_id: world.attendant.userId,
      mode: 'totals',
      nozzles: JSON.stringify([
        {
          nozzle_id: nozzle.LPG,
          opening_meter: shown(meter.LPG),
          previous_meter: shown(meter.LPG),
        },
      ]),
    });
    const gas = BigInt(5_000 + index * 250);
    meter.LPG += gas / 10n;
    const gasKobo = sell('LPG', gas, price.LPG!);
    const typed = { card: 120_000n, transfer: index % 4 === 0 ? 50_000n : 0n };
    day.fuelPaid.card += typed.card;
    day.fuelPaid.transfer += typed.transfer;
    day.fuelPaid.cash += gasKobo - typed.card - typed.transfer;
    const gasCash = gasKobo - typed.card - typed.transfer;
    day.toLodgeKobo += gasCash;
    add('shift_closings', 700, {
      shift_id: evening,
      nozzles: JSON.stringify([{ nozzle_id: nozzle.LPG, closing_meter: shown(meter.LPG) }]),
      card_kobo: typed.card.toString(),
      transfer_kobo: typed.transfer.toString(),
      declared_cash_kobo: gasCash.toString(),
      expected_cash_kobo: gasCash.toString(),
    });

    // ---- The mart till, with a float that stays.
    const float = 500_000n;
    const till = add('till_sessions', 90, {
      cashier_id: world.attendant.userId,
      opening_float_kobo: float.toString(),
    });
    let tillCash = float;
    const first = shopSale(till, 120, [['cash', 335_000n]], 2n, 1n);
    shopSale(
      till,
      130,
      [
        ['card', 200_000n],
        ['cash', 15_000n],
      ],
      2n,
      0n,
    );
    shopSale(till, 140, [['transfer', 107_500n]], 1n, 0n);
    tillCash += 350_000n;
    if (index % 5 === 0) {
      const wrong = shopSale(till, 150, [['cash', 107_500n]], 1n, 0n);
      add('mart_sale_voids', 151, {
        till_session_id: till,
        sale_id: wrong.saleId,
        reason: 'mistake',
        note: null,
        approved_by: world.manager.userId,
      });
      day.shopPaid.cash -= 107_500n;
    }
    if (index % 3 === 0 && yesterday) {
      // POS-09: a bottle bought yesterday comes back today, paid out of today's till.
      add('mart_returns', 160, {
        till_session_id: till,
        sale_id: yesterday.saleId,
        reason: 'faulty',
        note: null,
        refund_method: 'cash',
        refund_kobo: '107500',
        approved_by: null,
        lines: JSON.stringify([
          {
            id: randomUUID(),
            sale_line_id: yesterday.waterLine,
            quantity_milli: '1000',
            condition: 'saleable',
          },
        ]),
      });
      day.shopRefunded.cash += 107_500n;
      tillCash -= 107_500n;
    }
    // The late day's sale is not uploaded yet, so nothing of the next day refers to it.
    yesterday = index === LATE ? null : first;
    if (index === 10) {
      // A big sale, and an expense out of it that is approved days after the till was counted.
      shopSale(till, 165, [['cash', 30n * 107_500n]], 30n, 0n);
      const expense = spend(170, 2_200_000n, 'till_cash', { till_session_id: till });
      day.expenses.approved += 2_200_000n;
      day.cashExpensesPaidKobo += 2_200_000n;
      tillCash += 30n * 107_500n - 2_200_000n;
      later.push(async () =>
        done(await owner.post(`/expenses/${expense}/decision`, { decision: 'approved' })),
      );
    }
    const tillOff = index % 7 === 0 ? -150_000n : 0n;
    const counted = tillCash + tillOff;
    const tillClosing = add('till_closings', 800, {
      till_session_id: till,
      attempt: 1,
      declared_cash_kobo: (index === 14 ? counted - 400_000n : counted).toString(),
      cash_count: null,
    });
    day.tillDifferenceKobo += tillOff;
    day.toLodgeKobo += counted - float;
    // POS-11: a till that is short waits for a decision, and the cashier opens no other meanwhile.
    const decideTill = async (closingId: string, decision: 'accept' | 'recount') =>
      done(
        await owner.post(`/mart/tills/${till}/decision`, {
          closingId,
          decision,
          comment: 'Checked the drawer',
        }),
      );
    if (index === 14)
      // Sent back once, then counted right.
      atOnce.push(async () => {
        await decideTill(tillClosing, 'recount');
        const again = uuidv7(clock(14, 820).getTime(), randomBytes(10));
        const data = {
          till_session_id: till,
          attempt: 2,
          declared_cash_kobo: counted.toString(),
          cash_count: null,
        };
        await send([{ table: 'till_closings', id: again, at: clock(14, 820), data }]);
        await decideTill(again, 'accept');
      });
    else if (tillOff !== 0n || index === 10) atOnce.push(() => decideTill(tillClosing, 'accept'));
    if (index === 12) {
      // POS-14: rung up before the count, uploaded after it: the sale joins the day, the count stays.
      const count = entries.length;
      shopSale(till, 145, [['cash', 107_500n]], 1n, 0n);
      const late = entries.splice(count);
      later.push(() => send(late));
    }

    // ---- SHF-13: a terminal for the whole day on day 17, and one of the shift's own on day 18.
    const terminal = (shiftId: string | null, totalKobo: bigint) =>
      later.push(async () =>
        done(
          await owner.post('/shifts/terminal-totals', {
            stationId: world.stationId,
            shiftId,
            tradingDay: dayOf(index),
            label: 'POS 1',
            totalKobo: totalKobo.toString(),
          }),
        ),
      );
    if (index === 17) {
      terminal(null, morningPaid.card + shopCard + typed.card - 75_000n);
      day.cardDifferenceKobo = -75_000n;
    }
    if (index === 18) {
      terminal(morning, morningPaid.card + shopCard + 20_000n);
      day.cardDifferenceKobo = 20_000n;
    }
    if (index === 19) {
      // EXP1-01: paid by transfer, by the manager, so no drawer knows of it.
      const count = entries.length;
      spend(200, 900_000n, 'bank_transfer', {});
      const byManager = entries.splice(count);
      atOnce.push(() => send(byManager, world.manager, managerPhone));
      day.expenses.approved += 900_000n;
    }

    if (index === LATE) heldBack = entries;
    else await send(entries);
    for (const step of atOnce) await step();
    if (index === 16) {
      // SHF-08: on a shift of its own, 20 litres pumped and poured back: in no sales figure.
      const test = (minute: number, table: string, data: object): Entry => ({
        table,
        id: uuidv7(clock(index, minute).getTime(), randomBytes(10)),
        at: clock(index, minute),
        data,
      });
      const opened = test(900, 'shifts', {
        attendant_id: world.attendant.userId,
        mode: 'per_transaction',
        nozzles: JSON.stringify([
          {
            nozzle_id: nozzle.PMS,
            opening_meter: shown(meter.PMS),
            previous_meter: shown(meter.PMS),
          },
        ]),
      });
      meter.PMS += 2_000n;
      await send([opened]);
      await send(
        [
          test(910, 'pump_tests', {
            shift_id: opened.id,
            nozzle_id: nozzle.PMS,
            dispensed_milli: '20000',
            returned_milli: '20000',
            witness_staff_number: world.attendant.staffNumber,
          }),
        ],
        world.manager,
        managerPhone,
      );
      await send([
        test(950, 'shift_closings', {
          shift_id: opened.id,
          nozzles: JSON.stringify([{ nozzle_id: nozzle.PMS, closing_meter: shown(meter.PMS) }]),
          declared_cash_kobo: '0',
          expected_cash_kobo: '0',
        }),
      ]);
      day.testedMilli += 20_000n;
    }
  }
  for (const step of later) await step();
  return {
    world,
    owner,
    managerWeb,
    from: days[0]!,
    to: days.at(-1)!,
    book,
    products,
    lateDay: dayOf(LATE),
    arriveLate: () => send(heldBack),
  };
}
