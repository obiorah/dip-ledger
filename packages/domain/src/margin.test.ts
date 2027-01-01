import { describe, expect, it } from 'vitest';
import {
  addMarginSales,
  fuelSteps,
  marginOf,
  stationProfit,
  type FuelMove,
  soldFuelCost,
} from './margin.js';

const naira = (n: number) => BigInt(n) * 100n;
const L = (litres: number) => BigInt(litres) * 1000n;
const sales = (costed: number, cost: number, uncosted = 0) => ({
  costedSalesKobo: naira(costed),
  costKobo: naira(cost),
  uncostedSalesKobo: naira(uncosted),
});

describe('gross margin (RPT-05)', () => {
  it('RPT-05 margin is the costed sales less their cost, and its percent is of those sales', () => {
    expect(marginOf(sales(10_000, 8_000))).toEqual({
      salesKobo: naira(10_000),
      costKobo: naira(8_000),
      marginKobo: naira(2_000),
      marginShare: 2000n,
      uncostedSalesKobo: 0n,
    });
    expect(marginOf(sales(8_000, 10_000))).toMatchObject({
      marginKobo: naira(-2_000),
      marginShare: -2500n,
    });
  });

  it('RPT-05 a sale with no cost is left out of the margin and shown, never costed at ₦0', () => {
    expect(marginOf(sales(10_000, 8_000, 5_000))).toMatchObject({
      salesKobo: naira(15_000),
      marginKobo: naira(2_000),
      marginShare: 2000n,
      uncostedSalesKobo: naira(5_000),
    });
    expect(marginOf(sales(0, 0, 5_000))).toEqual({
      salesKobo: naira(5_000),
      costKobo: null,
      marginKobo: null,
      marginShare: null,
      uncostedSalesKobo: naira(5_000),
    });
  });

  it('RPT-05 a total is worked out from the sums, not from adding percents', () => {
    const total = addMarginSales([sales(10_000, 5_000), sales(90_000, 81_000, 1_000)]);
    expect(marginOf(total)).toMatchObject({
      salesKobo: naira(101_000),
      marginKobo: naira(14_000),
      marginShare: 1400n,
    });
  });
});

describe('the cost of fuel sold (BR-WET-06, RPT-05)', () => {
  const at = (n: number) => new Date(Date.UTC(2027, 0, 1, n));
  const moves: FuelMove[] = [
    {
      id: 'd1',
      type: 'delivery',
      at: at(1),
      quantityMilli: L(10_000),
      landedKobo: naira(8_000_000),
    },
    { id: 's1', type: 'sale', at: at(2), quantityMilli: -L(5_000) },
    {
      id: 'd2',
      type: 'delivery',
      at: at(3),
      quantityMilli: L(5_000),
      landedKobo: naira(4_500_000),
    },
    { id: 's2', type: 'sale', at: at(4), quantityMilli: -L(1_000) },
  ];
  const costOf = (steps: ReturnType<typeof fuelSteps>, id: string) =>
    steps.find((step) => step.event.id === id)!;

  it('RPT-05 BR-WET-06 each sale costs the average when it happened, not today’s', () => {
    const steps = fuelSteps(moves);
    expect(costOf(steps, 's1').valueKobo).toBe(-naira(4_000_000)); // 5,000 L at ₦800
    expect(costOf(steps, 's2').valueKobo).toBe(-naira(850_000)); // 1,000 L at ₦850
  });

  it('RPT-05 a delivery that arrives late corrects the cost of the sales after it', () => {
    const late: FuelMove = {
      id: 'd0',
      type: 'delivery',
      at: at(1.5),
      quantityMilli: L(10_000),
      landedKobo: naira(9_000_000),
    };
    // (10,000 × 800 + 10,000 × 900) ÷ 20,000 = ₦850
    expect(costOf(fuelSteps([...moves, late]), 's1').valueKobo).toBe(-naira(4_250_000));
  });

  it('SHF-17 RPT-05 a reversed sale and its reversal cost nothing', () => {
    const steps = fuelSteps([
      ...moves,
      { id: 'r', type: 'reversal', at: at(2), quantityMilli: L(5_000), reversesId: 's1' },
      { id: 's3', type: 'sale', at: at(2), quantityMilli: -L(4_000) },
    ]);
    expect(costOf(steps, 's1')).toMatchObject({ happened: false, valueKobo: 0n });
    expect(costOf(steps, 'r')).toMatchObject({ happened: false, valueKobo: 0n });
    expect(costOf(steps, 's3').valueKobo).toBe(-naira(3_200_000));
  });

  it('BR-WET-06 at the same moment a sale leaves before the delivery is averaged, whatever their ids', () => {
    for (const [sale, delivery] of [
      ['a', 'b'],
      ['b', 'a'],
    ] as const) {
      const steps = fuelSteps([
        moves[0]!,
        { id: sale, type: 'sale', at: at(5), quantityMilli: -L(5_000) },
        {
          id: delivery,
          type: 'delivery',
          at: at(5),
          quantityMilli: L(5_000),
          landedKobo: naira(4_500_000),
        },
      ]);
      expect(costOf(steps, delivery).after.averageMillikobo).toBe(85_000_000n);
    }
  });
});

describe('the station’s profit and loss (EXP1-05)', () => {
  const lines = stationProfit({
    fuel: sales(100_000, 90_000, 2_000),
    shop: sales(10_000, 6_000, 1_000),
    expenses: [
      { name: 'Diesel for generator', amountKobo: naira(3_000) },
      { name: 'Repairs', amountKobo: naira(500) },
    ],
    writeOffsKobo: naira(200),
    countDifferencesKobo: naira(-100),
    fuelDifferenceKobo: naira(-1_500),
    lostOnTheWayKobo: naira(50),
    costCorrectionsKobo: naira(20),
  });
  const amount = (key: string) => lines.find((line) => line.key === key)!.amountKobo;

  it('EXP1-05 RPT-05 expenses by category, write-offs, count differences and fuel lost each have a line', () => {
    expect(lines.map((line) => [line.label, line.amountKobo])).toEqual([
      ['Fuel sales', naira(102_000)],
      ['Shop sales without VAT', naira(11_000)],
      ['Left out: sales with no cost', naira(-3_000)],
      ['Cost of fuel sold', naira(-90_000)],
      ['Cost of shop goods sold', naira(-6_000)],
      ['Gross margin', naira(14_000)],
      ['Expense: Diesel for generator', naira(-3_000)],
      ['Expense: Repairs', naira(-500)],
      ['Shop write-offs', naira(-200)],
      ['Stock count differences', naira(-100)],
      ['Fuel loss or gain in the tanks', naira(-1_500)],
      ['Sent to another tank or station and not arrived', naira(-50)],
      ['Shop cost corrections', naira(20)],
      ['Left after these', naira(8_670)],
    ]);
  });

  it('RPT-05 the lines before the margin add up to it, and the lines after it to what is left', () => {
    const at = lines.findIndex((line) => line.key === 'gross_margin');
    const add = (part: typeof lines) => part.reduce((all, line) => all + line.amountKobo!, 0n);
    expect(add(lines.slice(0, at))).toBe(amount('gross_margin'));
    expect(amount('gross_margin')! + add(lines.slice(at + 1, -1))).toBe(amount('profit'));
  });

  const nothing = {
    fuel: null,
    shop: null,
    expenses: [{ name: 'Repairs', amountKobo: null }],
    writeOffsKobo: null,
    countDifferencesKobo: null,
    fuelDifferenceKobo: null,
    lostOnTheWayKobo: null,
    costCorrectionsKobo: null,
  };

  it('EXP1-05 RPT-05 a station with nothing recorded has no figure on any line, not ₦0.00', () => {
    expect(new Set(stationProfit(nothing).map((line) => line.amountKobo))).toEqual(new Set([null]));
  });

  it('EXP1-05 RPT-05 what is not recorded is in no sum, and without a margin there is no result', () => {
    const at = (input: Parameters<typeof stationProfit>[0], key: string) =>
      stationProfit(input).find((line) => line.key === key)!.amountKobo;
    const fuelOnly = { ...nothing, fuel: sales(100_000, 90_000, 0) };
    expect(at(fuelOnly, 'shop_sales')).toBeNull();
    expect(at(fuelOnly, 'gross_margin')).toBe(naira(10_000));
    expect(at(fuelOnly, 'profit')).toBe(naira(10_000));
    const expensesOnly = { ...nothing, expenses: [{ name: 'Repairs', amountKobo: naira(500) }] };
    expect(at(expensesOnly, 'expense:Repairs')).toBe(naira(-500));
    expect(at(expensesOnly, 'profit')).toBeNull();
    // Sold, but at no known cost.
    const uncosted = { ...nothing, fuel: sales(0, 0, 2_000) };
    expect(at(uncosted, 'fuel_sales')).toBe(naira(2_000));
    expect(at(uncosted, 'fuel_cost')).toBeNull();
    expect(at(uncosted, 'profit')).toBeNull();
  });
});

describe('RPT-05 what the fuel of a shift cost', () => {
  it('RPT-05 litres sold without an entry in the tank ledger have no cost, never ₦0', () => {
    expect(soldFuelCost(1000n, [])).toBeNull();
    expect(soldFuelCost(0n, [])).toBe(0n);
    expect(soldFuelCost(1000n, [{ valueKobo: -700n }, { valueKobo: -50n }])).toBe(750n);
    expect(soldFuelCost(1000n, [{ valueKobo: -700n }, { valueKobo: null }])).toBeNull();
  });
});
