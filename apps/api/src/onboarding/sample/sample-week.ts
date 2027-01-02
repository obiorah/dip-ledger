import { randomBytes, randomUUID } from 'node:crypto';
import { tradingDayBounds, uuidv7, type DayStart } from '@dip-ledger/domain';

// ONB-05 (ADR 0034): a made-up week of one station, as the records its phone would have sent. Everything is worked out from
// fixed lists, so that two samples tell the same story, and the totals agree because the services work them out.
// The week ends yesterday. All names are made up.

const MINUTE = 60_000;
export const SAMPLE_DAYS = 7;
export const SAMPLE_STATION = {
  name: 'Sample station',
  code: 'SAMPLE',
  address: '1 Sample Avenue',
  state: 'Lagos',
  lga: 'Ikeja',
};
export const SAMPLE_PRICES = { PMS: 95_000n, AGO: 118_000n } as const;
/** A straight dip chart to 2,500 mm for each. */
export const SAMPLE_TANKS = [
  { preset: 'PMS', name: 'Tank 1 (PMS)', capacityMilli: 45_000_000n },
  { preset: 'AGO', name: 'Tank 2 (AGO)', capacityMilli: 33_000_000n },
] as const;
export const SAMPLE_PUMPS = [
  { name: 'Pump 1', nozzles: ['PMS', 'PMS'] },
  { name: 'Pump 2', nozzles: ['PMS', 'AGO'] },
] as const;
export const SAMPLE_STARTING_METER = 1_000_000n;
export const CHART_MM = 2_500n;

/** Prices and costs in naira. `received` is more than the week below sells of it. */
export const SAMPLE_ITEMS = [
  { name: 'Table water 75cl', category: 'Drinks', price: 300, cost: 180, received: 96 },
  { name: 'Soft drink 50cl', category: 'Drinks', price: 500, cost: 350, received: 72 },
  { name: 'Malt drink 33cl', category: 'Drinks', price: 700, cost: 520, received: 48 },
  { name: 'Orange juice 1L', category: 'Drinks', price: 1_800, cost: 1_350, received: 24 },
  { name: 'Biscuits', category: 'Snacks', price: 250, cost: 150, received: 60 },
  { name: 'Plantain chips', category: 'Snacks', price: 400, cost: 250, received: 60 },
  { name: 'Groundnuts', category: 'Snacks', price: 300, cost: 170, received: 48 },
  { name: 'Chocolate bar', category: 'Snacks', price: 900, cost: 640, received: 36 },
  { name: 'Engine oil 1L', category: 'Car care', price: 6_500, cost: 5_100, received: 24 },
  { name: 'Car air freshener', category: 'Car care', price: 2_000, cost: 1_400, received: 18 },
] as const;
const CHIPS = 5;

export interface SampleWorld {
  stationId: string;
  /** The first of the seven trading days, and the days after it. */
  days: readonly string[];
  dayStart: DayStart;
  deviceCode: number;
  products: { PMS: string; AGO: string };
  tanks: { PMS: string; AGO: string };
  /** Three of petrol and then one of diesel, as SAMPLE_PUMPS has them. */
  nozzles: readonly string[];
  /** In the order of SAMPLE_ITEMS. */
  items: readonly string[];
  suppliers: { drinks: string; goods: string };
  categories: Readonly<Record<'generator_diesel' | 'cleaning' | 'repairs', string>>;
  people: Readonly<Record<SamplePerson, string>>;
}
export type SamplePerson = 'manager' | 'morning' | 'evening' | 'cashier';

export interface SampleRecord {
  table: string;
  id: string;
  by: SamplePerson;
  at: Date;
  data: Record<string, string | null>;
}

export interface SampleWeek {
  records: SampleRecord[];
  /** For the bank: what each day's shifts took by transfer, and the cash there was to take to the bank. */
  money: { day: string; transfersKobo: bigint[]; cashKobo: bigint }[];
}

const naira = (n: number) => BigInt(n) * 100n;
const litres = (n: number) => BigInt(n) * 1000n;
const meterText = (ml: bigint) =>
  `${ml / 1000n}.${((ml % 1000n) / 10n).toString().padStart(2, '0')}`;
/** The dip that reads nearest to a volume. */
const dipOf = (ml: bigint, capacity: bigint) => (ml * CHART_MM + capacity / 2n) / capacity;

/** What each shift sells, in litres, day by day. */
const SOLD = {
  morning: {
    PMS: [1_850, 1_720, 1_980, 1_640, 2_100, 1_790, 1_910],
    AGO: [310, 280, 420, 260, 380, 300, 350],
  },
  evening: {
    PMS: [2_210, 2_050, 2_340, 1_980, 2_450, 2_160, 2_280],
    AGO: [240, 330, 290, 410, 270, 360, 320],
  },
} as const;
/** The cash a shift had too little of: one the manager may accept, and last night's, which waits for the owner. */
const SHORT: Record<string, bigint> = { '2 evening': naira(3_500), '6 evening': naira(14_500) };
const DELIVERY_DAY = 3;
const DELIVERED = litres(20_000);
/** One night some petrol is missing from the tank, beyond what may be lost. */
const LOSS = { day: 5, ml: litres(260) };
const SHORT_TERMINAL_DAY = 4;

export function sampleWeek(world: SampleWorld): SampleWeek {
  const records: SampleRecord[] = [];
  const add = (table: string, by: SamplePerson, at: Date, data: SampleRecord['data']) => {
    const id = uuidv7(at.getTime(), randomBytes(10));
    records.push({ table, id, by, at, data });
    return id;
  };
  const capacity = { PMS: SAMPLE_TANKS[0].capacityMilli, AGO: SAMPLE_TANKS[1].capacityMilli };
  const inTank = { PMS: litres(30_000), AGO: litres(18_000) };
  const meters = world.nozzles.map(() => SAMPLE_STARTING_METER);
  const money: SampleWeek['money'] = [];
  let receiptSeq = 0;

  const dip = (fuel: 'PMS' | 'AGO', purpose: string, at: Date) =>
    add('dips', 'manager', at, {
      tank_id: world.tanks[fuel],
      purpose,
      dip_mm: dipOf(inTank[fuel], capacity[fuel]).toString(),
    });

  /** A shift on both pumps, recorded as totals at its end. */
  const shift = (who: 'morning' | 'evening', index: number, from: Date, to: Date) => {
    const pms = litres(SOLD[who].PMS[index]!);
    const ago = litres(SOLD[who].AGO[index]!);
    const sold = [(pms * 40n) / 100n, (pms * 35n) / 100n, (pms * 25n) / 100n, ago];
    const shiftId = add('shifts', who, from, {
      attendant_id: world.people[who],
      mode: 'totals',
      nozzles: JSON.stringify(
        world.nozzles.map((id, i) => ({
          nozzle_id: id,
          previous_meter: meterText(meters[i]!),
          opening_meter: meterText(meters[i]!),
        })),
      ),
    });
    sold.forEach((ml, i) => (meters[i] = meters[i]! + ml));
    inTank.PMS -= pms;
    inTank.AGO -= ago;
    const sales = (pms * SAMPLE_PRICES.PMS + ago * SAMPLE_PRICES.AGO) / 1000n;
    const part = (percent: bigint) => ((sales * percent) / 100n / 100_000n) * 100_000n;
    const card = part(38n);
    const transfer = part(27n);
    const expected = sales - card - transfer;
    const short = SHORT[`${index} ${who}`] ?? 0n;
    const closingId = add('shift_closings', who, to, {
      shift_id: shiftId,
      nozzles: JSON.stringify(
        world.nozzles.map((id, i) => ({ nozzle_id: id, closing_meter: meterText(meters[i]!) })),
      ),
      card_kobo: card.toString(),
      transfer_kobo: transfer.toString(),
      declared_cash_kobo: (expected - short).toString(),
      expected_cash_kobo: expected.toString(),
    });
    return { closingId, card, transfer, cash: expected - short, short };
  };

  world.days.forEach((day, index) => {
    const { from } = tradingDayBounds(day, world.dayStart);
    const at = (minutes: number) => new Date(from.getTime() + minutes * MINUTE);
    if (index === 0) {
      dip('PMS', 'opening', at(5));
      dip('AGO', 'opening', at(6));
      // INV-03: the week's goods, from two suppliers, before the shop opens.
      for (const [supplier, category, invoice] of [
        [world.suppliers.drinks, 'Drinks', 'SMP-1001'],
        [world.suppliers.goods, null, 'SMP-2001'],
      ] as const)
        add('goods_receipts', 'manager', at(20), {
          supplier_id: supplier,
          order_id: null,
          supplier_invoice_no: invoice,
          note: '',
          lines: JSON.stringify(
            SAMPLE_ITEMS.flatMap((item, i) =>
              (item.category === 'Drinks') === (category === 'Drinks')
                ? [
                    {
                      orderLineId: null,
                      productId: world.items[i],
                      unitId: null,
                      quantityMilli: String(item.received * 1000),
                      unitCostKobo: naira(item.cost).toString(),
                      batchNo: '',
                      expiresOn: null,
                    },
                  ]
                : [],
            ),
          ),
        });
    }

    const morning = shift('morning', index, at(30), at(7 * 60));
    if (index === DELIVERY_DAY) {
      const beforeId = dip('PMS', 'delivery_before', at(7 * 60 + 10));
      inTank.PMS += DELIVERED;
      const afterId = dip('PMS', 'delivery_after', at(7 * 60 + 50));
      add('deliveries', 'manager', at(7 * 60 + 55), {
        product_id: world.products.PMS,
        depot: 'Sample depot',
        supplier: 'Sample Petroleum',
        waybill_no: 'SMP-WB-20417',
        truck_no: 'SMP 482 XA',
        driver_name: 'Sule Garba',
        waybill_milli: DELIVERED.toString(),
        discharge_started_at: at(7 * 60 + 15).toISOString(),
        discharge_ended_at: at(7 * 60 + 45).toISOString(),
        product_cost_per_unit_kobo: '88000',
        freight_kobo: naira(150_000).toString(),
        other_costs_kobo: naira(20_000).toString(),
        tanks: JSON.stringify([
          {
            tank_id: world.tanks.PMS,
            before_dip_id: beforeId,
            after_dip_id: afterId,
            nothing_sold: true,
            meters: [],
          },
        ]),
      });
    }
    const evening = shift('evening', index, at(8 * 60), at(15 * 60));
    if (evening.short > 0n && evening.short < naira(10_000))
      add('shift_decisions', 'manager', at(15 * 60 + 20), {
        declaration_id: evening.closingId,
        decision: 'approve',
        comment: 'Wrong change given to one customer. The attendant was told.',
      });
    // SHF-13, BR-SHF-09: the card terminal's own total; one day it is less than the shifts wrote down.
    add('terminal_totals', 'manager', at(15 * 60 + 30), {
      trading_day: day,
      label: 'POS 1',
      total_kobo: (
        morning.card +
        evening.card -
        (index === SHORT_TERMINAL_DAY ? naira(4_000) : 0n)
      ).toString(),
    });
    if (index === LOSS.day) inTank.PMS -= LOSS.ml;
    dip('PMS', 'closing', at(16 * 60));
    dip('AGO', 'closing', at(16 * 60 + 2));

    money.push({
      day,
      transfersKobo: [morning.transfer, evening.transfer],
      cashKobo: morning.cash + evening.cash + shop(index, at),
    });

    if (index === 1) expense('generator_diesel', 18_000, 'Sample Energy', 'bank_transfer', at(500));
    if (index === 3) expense('cleaning', 6_500, 'Blessing Cleaners', 'card', at(520));
    // EXP1-02: above the limit, so it waits for the owner.
    if (index === 6) expense('repairs', 45_000, 'Pump Masters', 'bank_transfer', at(540));
    function expense(
      category: keyof SampleWorld['categories'],
      amount: number,
      payee: string,
      source: string,
      when: Date,
    ) {
      add('expenses', 'manager', when, {
        category_id: world.categories[category],
        amount_kobo: naira(amount).toString(),
        payee,
        source,
        spent_on: day,
        note: null,
      });
    }
    if (index === 4)
      add('stock_write_offs', 'manager', at(600), {
        product_id: world.items[CHIPS]!,
        quantity_milli: '2000',
        reason: 'damaged',
        note: 'Torn packs',
      });
  });

  /** One day of the shop: a till, nine sales, and the count. Gives the cash of its sales. */
  function shop(index: number, at: (minutes: number) => Date): bigint {
    const float = naira(5_000);
    let cash = 0n;
    let card = 0n;
    const tillId = add('till_sessions', 'cashier', at(60), {
      cashier_id: world.people.cashier,
      opening_float_kobo: float.toString(),
    });
    for (let n = 0; n < 9; n++) {
      // Another basket each time, the same in every sample: one to three items next to each other on the shelf.
      const first = (index * 3 + n * 7) % SAMPLE_ITEMS.length;
      const lines = Array.from({ length: 1 + ((n + index) % 3) }, (_, i) => {
        const which = (first + i * 3) % SAMPLE_ITEMS.length;
        const price = SAMPLE_ITEMS[which]!.price;
        return { which, price, quantity: price > 1_000 ? 1 : 1 + ((n + i) % 2) };
      });
      const total = naira(lines.reduce((sum, line) => sum + line.price * line.quantity, 0));
      const method = (['cash', 'card', 'cash', 'transfer', 'cash'] as const)[n % 5]!;
      if (method === 'cash') cash += total;
      if (method === 'card') card += total;
      receiptSeq += 1;
      add('mart_sales', 'cashier', at(95 + n * 80), {
        till_session_id: tillId,
        receipt_no: `${SAMPLE_STATION.code}-${world.deviceCode}-${receiptSeq}`,
        receipt_seq: String(receiptSeq),
        sale_discount_kobo: '0',
        total_kobo: total.toString(),
        approved_by: null,
        lines: JSON.stringify(
          lines.map((line) => ({
            id: randomUUID(),
            product_id: world.items[line.which],
            unit_id: null,
            quantity_milli: String(line.quantity * 1000),
            unit_price_kobo: naira(line.price).toString(),
            price_source: 'retail',
            line_discount_kobo: '0',
          })),
        ),
        payments: JSON.stringify([
          {
            id: randomUUID(),
            method,
            amount_kobo: total.toString(),
            tendered_kobo:
              method === 'cash'
                ? (((total + naira(1_000) - 1n) / naira(1_000)) * naira(1_000)).toString()
                : null,
            reference: method === 'transfer' ? `SMP${receiptSeq}` : null,
          },
        ]),
      });
    }
    add('till_closings', 'cashier', at(14 * 60), {
      till_session_id: tillId,
      attempt: '1',
      declared_cash_kobo: (float + cash).toString(),
      // PRD-GAPS No. 112: the shop's own card terminal.
      terminals:
        card > 0n ? JSON.stringify([{ label: 'POS 2', total_kobo: card.toString() }]) : null,
    });
    return cash;
  }

  // As a phone sends them: in the order they were made, or a sale would come before the goods it sells.
  records.sort((one, other) => one.at.getTime() - other.at.getTime());
  return { records, money };
}
