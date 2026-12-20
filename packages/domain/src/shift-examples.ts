import { parseNaira, parseQuantity } from './money.js';
import type { PriceRecord } from './prices.js';
import {
  cashVarianceKobo,
  DEFAULT_VARIANCE_THRESHOLDS,
  nonCashFromSales,
  priceSegments,
  shiftTotals,
  varianceBand,
  type NozzleProblem,
  type ShiftMode,
  type VarianceBand,
} from './shifts.js';

// SHF-16: the worked examples of the shift maths. The domain, the API and the station app each run all of
// them. The expected figures were worked out by hand: never change one to make a test pass.

/** Amounts are naira and quantities litres, as on paper. Times are minutes after the shift opened. */
interface ExampleNozzle {
  opening: string;
  closing: string;
  /** The price at opening, then each change as [minutes, price]. */
  prices: [string, ...[number, string][]];
  /** Interim readings as [the minute the price changed, the minute it was read, the meter]. */
  readings?: [number, number, string][];
  /** Pump tests as [minute, litres returned]. */
  tests?: [number, string][];
  /** New meters as [minute, the old one's last reading, the new one's first]. */
  resets?: [number, string, string][];
}

export interface ShiftExample {
  name: string;
  mode?: ShiftMode;
  nozzles: ExampleNozzle[];
  /** What was rung up, or in totals mode what the attendant entered, by payment method. */
  sales?: [method: 'cash' | 'card' | 'transfer', amount: string][];
  pettyCash?: string;
  declared: string;
  expected:
    | {
        /** Litres sold, per nozzle and price. */
        sold: string[][];
        sales: string;
        cash: string;
        variance: string;
        band: VarianceBand;
        late?: true;
      }
    | { problem: NozzleProblem['code'] };
}

const HALF_THOUSAND: ExampleNozzle = { opening: '1000', closing: '1500', prices: ['865'] };
const PRICE_UP: ExampleNozzle = { ...HALF_THOUSAND, prices: ['865', [120, '900']] };
const PART_PAID: ShiftExample['sales'] = [
  ['card', '60000'],
  ['cash', '282500'],
  ['transfer', '50000'],
  ['card', '40000'],
];
/** 500 L at ₦865, ₦150,000 of it not in cash. */
const paid = (
  name: string,
  declared: string,
  variance: string,
  band: VarianceBand,
): ShiftExample => ({
  name,
  nozzles: [HALF_THOUSAND],
  sales: PART_PAID,
  declared,
  expected: { sold: [['500']], sales: '432500', cash: '282500', variance, band },
});
/** Everything paid in cash and declared in full. */
const balanced = (
  name: string,
  nozzles: ExampleNozzle[],
  sold: string[][],
  sales: string,
): ShiftExample => ({
  name,
  nozzles,
  declared: sales,
  expected: { sold, sales, cash: sales, variance: '0', band: 'automatic' },
});
const refused = (
  name: string,
  nozzle: ExampleNozzle,
  problem: NozzleProblem['code'],
): ShiftExample => ({ name, nozzles: [nozzle], declared: '0', expected: { problem } });

export const SHIFT_EXAMPLES: readonly ShiftExample[] = [
  // Payment methods and approval bands
  paid('cash, card and transfer, balanced', '282500', '0', 'automatic'),
  paid('shortage of exactly tier 1', '281500', '-1000', 'automatic'),
  paid('shortage one kobo above tier 1', '281499.99', '-1000.01', 'manager'),
  paid('shortage of exactly tier 2', '272500', '-10000', 'manager'),
  paid('shortage one kobo above tier 2', '272499.99', '-10000.01', 'owner'),
  paid('overage for the manager', '284000', '1500', 'manager'),
  paid('overage for the owner', '307500', '25000', 'owner'),
  {
    name: 'petty cash paid from the shift',
    nozzles: [HALF_THOUSAND],
    sales: PART_PAID,
    pettyCash: '5000',
    declared: '277500',
    expected: {
      sold: [['500']],
      sales: '432500',
      cash: '277500',
      variance: '0',
      band: 'automatic',
    },
  },
  {
    name: 'more on cards than the meter sold',
    nozzles: [HALF_THOUSAND],
    sales: [['card', '440000']],
    declared: '0',
    expected: {
      sold: [['500']],
      sales: '432500',
      cash: '-7500',
      variance: '7500',
      band: 'manager',
    },
  },

  // Totals mode
  {
    name: 'totals mode: cash is what is left',
    mode: 'totals',
    nozzles: [HALF_THOUSAND],
    sales: [
      ['card', '200000'],
      ['transfer', '82500'],
    ],
    declared: '149500',
    expected: {
      sold: [['500']],
      sales: '432500',
      cash: '150000',
      variance: '-500',
      band: 'automatic',
    },
  },
  {
    name: 'totals mode: nothing paid in cash',
    mode: 'totals',
    nozzles: [HALF_THOUSAND],
    sales: [['card', '432500']],
    declared: '0',
    expected: { sold: [['500']], sales: '432500', cash: '0', variance: '0', band: 'automatic' },
  },

  // Shifts that sold nothing
  balanced('zero sales', [{ ...HALF_THOUSAND, closing: '1000' }], [['0']], '0'),
  balanced(
    'zero sales, only a pump test',
    [{ opening: '1000', closing: '1020', prices: ['865'], tests: [[30, '20']] }],
    [['0']],
    '0',
  ),
  balanced(
    'zero sales across a price change',
    [{ ...PRICE_UP, closing: '1000', readings: [[120, 125, '1000']] }],
    [['0', '0']],
    '0',
  ),
  {
    name: 'zero sales, but cash handed in',
    nozzles: [{ ...HALF_THOUSAND, closing: '1000' }],
    declared: '5000',
    expected: { sold: [['0']], sales: '0', cash: '0', variance: '5000', band: 'manager' },
  },

  // Meters and rounding
  balanced(
    'part litres',
    [{ opening: '1234.56', closing: '1357.89', prices: ['865'] }],
    [['123.33']],
    '106680.45',
  ),
  balanced(
    'half a kobo rounds up',
    [{ opening: '10', closing: '10.01', prices: ['865.50'] }],
    [['0.01']],
    '8.66',
  ),
  balanced(
    'less than half a kobo rounds down',
    [{ opening: '10', closing: '10.01', prices: ['865.40'] }],
    [['0.01']],
    '8.65',
  ),
  balanced(
    'a million litres',
    [{ opening: '0', closing: '1000000', prices: ['1250'] }],
    [['1000000']],
    '1250000000',
  ),

  // Several nozzles
  balanced(
    'two nozzles of one product',
    [HALF_THOUSAND, { opening: '2000', closing: '2300', prices: ['865'] }],
    [['500'], ['300']],
    '692000',
  ),
  balanced(
    'two products',
    [HALF_THOUSAND, { opening: '700', closing: '800', prices: ['1250'] }],
    [['500'], ['100']],
    '557500',
  ),
  balanced(
    'four nozzles, one idle',
    [
      { opening: '1000', closing: '1100', prices: ['865'] },
      { opening: '2000', closing: '2200', prices: ['865'] },
      { opening: '3000', closing: '3000', prices: ['865'] },
      { opening: '4000', closing: '4050', prices: ['865'] },
    ],
    [['100'], ['200'], ['0'], ['50']],
    '302750',
  ),
  balanced(
    'each nozzle rounds on its own',
    [
      { opening: '10', closing: '10.01', prices: ['865.50'] },
      { opening: '20', closing: '20.01', prices: ['865.50'] },
    ],
    [['0.01'], ['0.01']],
    '17.32',
  ),

  // Pump tests
  balanced(
    'pump test returned to the tank',
    [{ opening: '1000', closing: '1520', prices: ['865'], tests: [[60, '20']] }],
    [['500']],
    '432500',
  ),
  balanced(
    'two pump tests',
    [
      {
        opening: '2000',
        closing: '2120.5',
        prices: ['865'],
        tests: [
          [60, '10'],
          [90, '10.5'],
        ],
      },
    ],
    [['100']],
    '86500',
  ),
  refused(
    'more returned than the meter counted',
    { opening: '1000', closing: '1010', prices: ['865'], tests: [[60, '20']] },
    'TESTS_ABOVE_METER',
  ),

  // Price changes during the shift
  balanced(
    'price goes up',
    [{ ...PRICE_UP, readings: [[120, 125, '1300']] }],
    [['300', '200']],
    '439500',
  ),
  balanced(
    'price goes down',
    [{ ...HALF_THOUSAND, prices: ['900', [120, '865']], readings: [[120, 125, '1300']] }],
    [['300', '200']],
    '443000',
  ),
  balanced(
    'two price changes',
    [
      {
        opening: '1000',
        closing: '1300',
        prices: ['865', [120, '900'], [240, '880']],
        readings: [
          [240, 241, '1250'],
          [120, 121, '1100'],
        ],
      },
    ],
    [['100', '150', '50']],
    '265500',
  ),
  balanced(
    'price change for one product only',
    [
      { ...PRICE_UP, readings: [[120, 125, '1300']] },
      { opening: '700', closing: '800', prices: ['1250'] },
    ],
    [['300', '200'], ['100']],
    '564500',
  ),
  balanced(
    'nothing sold after the price change',
    [{ ...PRICE_UP, readings: [[120, 125, '1500']] }],
    [['500', '0']],
    '432500',
  ),
  balanced(
    'a price set again at the same amount is no change',
    [{ ...HALF_THOUSAND, prices: ['865', [120, '865']] }],
    [['500']],
    '432500',
  ),
  balanced(
    'reading taken exactly 30 minutes after the change',
    [{ ...PRICE_UP, readings: [[120, 150, '1300']] }],
    [['300', '200']],
    '439500',
  ),
  {
    name: 'reading taken 31 minutes after the change is an estimate',
    nozzles: [{ ...PRICE_UP, readings: [[120, 151, '1300']] }],
    declared: '439500',
    expected: {
      sold: [['300', '200']],
      sales: '439500',
      cash: '439500',
      variance: '0',
      band: 'automatic',
      late: true,
    },
  },
  refused('no reading for the price change', PRICE_UP, 'INTERIM_READING_MISSING'),
  refused(
    'reading below the opening meter',
    { ...PRICE_UP, readings: [[120, 125, '990']] },
    'METER_WENT_DOWN',
  ),

  // Price changes with pump tests
  balanced(
    'pump test before the price change',
    [{ ...PRICE_UP, closing: '1520', readings: [[120, 125, '1320']], tests: [[60, '20']] }],
    [['300', '200']],
    '439500',
  ),
  balanced(
    'pump test after the price change',
    [{ ...PRICE_UP, closing: '1520', readings: [[120, 125, '1300']], tests: [[180, '20']] }],
    [['300', '200']],
    '439500',
  ),
  balanced(
    'pump test after the change but before its reading',
    [{ ...PRICE_UP, closing: '1520', readings: [[120, 140, '1320']], tests: [[130, '20']] }],
    [['300', '200']],
    '439500',
  ),

  // New meters
  balanced(
    'new meter',
    [{ opening: '99990', closing: '495', prices: ['865'], resets: [[60, '99995', '0']] }],
    [['500']],
    '432500',
  ),
  balanced(
    'new meter and a pump test',
    [
      {
        opening: '1000',
        closing: '420',
        prices: ['865'],
        resets: [[60, '1100', '0']],
        tests: [[70, '20']],
      },
    ],
    [['500']],
    '432500',
  ),
  balanced(
    'new meter before a price change',
    [
      {
        ...PRICE_UP,
        closing: '300',
        resets: [[60, '1200', '0']],
        readings: [[120, 125, '100']],
      },
    ],
    [['300', '200']],
    '439500',
  ),
  balanced(
    'new meter after a price change',
    [
      {
        ...PRICE_UP,
        closing: '150',
        readings: [[120, 125, '1300']],
        resets: [[180, '1400', '50']],
      },
    ],
    [['300', '200']],
    '439500',
  ),
  refused(
    'closing below opening with no new meter',
    { ...HALF_THOUSAND, closing: '999.99' },
    'METER_WENT_DOWN',
  ),
  refused(
    'closing below where the new meter started',
    { ...HALF_THOUSAND, closing: '50', resets: [[60, '1200', '100']] },
    'METER_WENT_DOWN',
  ),
];

const OPENED = Date.UTC(2026, 11, 28, 5);
const after = (minutes: number) => new Date(OPENED + minutes * 60_000);
const CLOSED = after(480);

const kobo = (text: string) => {
  const value = parseNaira(text.replace('-', ''));
  if (value === null) throw new Error(`Not an amount: ${text}`);
  return text.startsWith('-') ? -value : value;
};
const litres = (text: string) => {
  const value = parseQuantity(text);
  if (value === null) throw new Error(`Not a quantity: ${text}`);
  return value;
};

/** What the shift maths makes of an example, and what it should, in the same shape to compare. */
export function workShiftExample(example: ShiftExample): { actual: unknown; expected: unknown } {
  const nozzles = example.nozzles.map((nozzle, index) => {
    const productId = `product-${index}`;
    const [first, ...changes] = nozzle.prices;
    const prices: PriceRecord[] = [[-60, first] as const, ...changes].map(([minute, amount]) => ({
      productId,
      stationId: null,
      priceKobo: kobo(amount),
      effectiveAt: after(minute),
    }));
    const segments = priceSegments(prices, productId, 'station', after(0), CLOSED);
    if (!segments) throw new Error(`${example.name}: no price`);
    return {
      nozzleId: `nozzle-${index}`,
      opening: litres(nozzle.opening),
      closing: litres(nozzle.closing),
      segments,
      interimReadings: (nozzle.readings ?? []).map(([change, read, meter]) => ({
        effectiveAt: after(change),
        readAt: after(read),
        meter: litres(meter),
      })),
      pumpTests: (nozzle.tests ?? []).map(([minute, returned]) => ({
        at: after(minute),
        returned: litres(returned),
      })),
      meterResets: (nozzle.resets ?? []).map(([minute, oldFinal, newStart]) => ({
        at: after(minute),
        oldFinal: litres(oldFinal),
        newStart: litres(newStart),
      })),
    };
  });
  const sales = (example.sales ?? []).map(([method, amount]) => ({
    method,
    amountKobo: kobo(amount),
  }));
  const outcome = shiftTotals(nozzles, {
    ...nonCashFromSales(sales),
    pettyCashKobo: kobo(example.pettyCash ?? '0'),
  });

  const want = example.expected;
  const expected =
    'problem' in want
      ? { problems: [want.problem] }
      : {
          sold: want.sold.map((parts) => parts.map(litres)),
          sales: kobo(want.sales),
          cash: kobo(want.cash),
          variance: kobo(want.variance),
          band: want.band,
          late: want.late ?? false,
        };
  if ('problems' in outcome) {
    return { actual: { problems: outcome.problems.map(({ code }) => code) }, expected };
  }
  const { totals } = outcome;
  const variance = cashVarianceKobo(kobo(example.declared), totals.expectedCashKobo);
  return {
    actual: {
      sold: totals.nozzles.map(({ segments }) => segments.map(({ sold }) => sold)),
      sales: totals.expectedSalesKobo,
      cash: totals.expectedCashKobo,
      variance,
      band: varianceBand(variance, DEFAULT_VARIANCE_THRESHOLDS),
      late: totals.latePriceReading,
    },
    expected,
  };
}
