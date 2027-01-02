/**
 * RPT-05, EXP1-05 (P1.7): gross margin and the station's profit and loss. Pure functions, no I/O.
 * ADR 0024 explains the rules: every cost is the weighted average at the moment of the sale, never today's,
 * and a sale with no cost is left out of the margin and shown, never counted as ₦0.
 */
import { stockSteps, type StockEvent, type StockStep } from './mart-stock.js';
import { shareOf } from './reports.js';
import { deliveredUnitCostMillikobo } from './wet-stock.js';

const sum = (values: readonly bigint[]) => values.reduce((total, value) => total + value, 0n);

// ---------------------------------------------------------------------------------------------------
// The margin of a product, a station or both together (RPT-05)

/** What was sold of one product at one station, less what came back. Money in kobo. */
export interface MarginSales {
  /** Sales whose cost is known, without the VAT owed on them. */
  costedSalesKobo: bigint;
  /** What those sales cost, at the average at the moment of each sale. */
  costKobo: bigint;
  /** Sales whose cost is missing, without VAT: in no margin. */
  uncostedSalesKobo: bigint;
}

export interface Margin {
  /** Every sale, without VAT. */
  salesKobo: bigint;
  /** Null when the cost of every sale is missing. */
  costKobo: bigint | null;
  marginKobo: bigint | null;
  /** The margin as hundredths of a percent of the sales whose cost is known. */
  marginShare: bigint | null;
  uncostedSalesKobo: bigint;
}

/**
 * RPT-05: margin = the sales whose cost is known − their cost.
 *
 * TODO(PRD-GAP): till prices include VAT (BR-MRT-06) and the costs typed are taken as VAT included too. Whether a
 * station may take the VAT it paid off again is a question for its accountant. Meanwhile (CTO, 1 Jan 2027): sales
 * without the VAT owed on them, less the cost as typed, so the margin is never shown too high.
 */
export function marginOf(sales: MarginSales): Margin {
  const { costedSalesKobo, costKobo, uncostedSalesKobo } = sales;
  const unknown = costedSalesKobo === 0n && costKobo === 0n && uncostedSalesKobo !== 0n;
  const marginKobo = costedSalesKobo - costKobo;
  return {
    salesKobo: costedSalesKobo + uncostedSalesKobo,
    costKobo: unknown ? null : costKobo,
    marginKobo: unknown ? null : marginKobo,
    marginShare: unknown ? null : shareOf(marginKobo, costedSalesKobo),
    uncostedSalesKobo,
  };
}

/** Adds sales up. A total's margin and share are worked out from these sums, never from adding shares. */
export function addMarginSales(all: readonly MarginSales[]): MarginSales {
  return {
    costedSalesKobo: sum(all.map((each) => each.costedSalesKobo)),
    costKobo: sum(all.map((each) => each.costKobo)),
    uncostedSalesKobo: sum(all.map((each) => each.uncostedSalesKobo)),
  };
}

// ---------------------------------------------------------------------------------------------------
// The cost of fuel (BR-WET-06, WET-11)

/** One change of a station's book stock of a fuel, from the tank ledger. */
export interface FuelMove {
  id: string;
  /** Left out when all moves are of one station. */
  stationId?: string;
  type: 'delivery' | 'sale' | 'transfer_out' | 'transfer_in' | 'reversal';
  /** When it counts: a delivery when its discharge ended, a shift's sales when it closed. */
  at: Date;
  quantityMilli: bigint;
  /** On a delivery: its landed cost as it stands now, or null while it is missing (WET-11). */
  landedKobo?: bigint | null;
  reversesId?: string;
  /** On transfer_out and transfer_in: the transfer, so that the arrival takes the cost it left with. */
  transferId?: string;
}

/**
 * BR-WET-06: a station and product's fuel replayed in the order things happened, with the cost each change
 * moved at. The same replay as the shop's (stockSteps). A delivery without a cost keeps the last known average
 * (WET-11); with stock at zero or below, the average becomes the delivered unit cost (CTO, 26 Dec 2026).
 *
 * WET-13 (CTO, 2 Jan 2027, ADR 0016): fuel that arrives by transfer brings the sending station's average of the
 * moment it left, and the receiving station's average is worked out again, as for shop goods (ADR 0021). So the moves
 * hold every station that sent to the one asked for. Without a cost at the sender the arrival has none either, and it
 * counts as a delivery without one.
 */
export function fuelSteps(moves: readonly FuelMove[]): StockStep[] {
  // At the same moment the average takes what left first, then what arrived.
  const arrives = (move: FuelMove) => move.type === 'delivery' || move.type === 'transfer_in';
  const idOf = new Map(moves.map((move) => [move.id, `${arrives(move) ? 1 : 0}:${move.id}`]));
  return stockSteps(
    moves.map((move): StockEvent => {
      const event = {
        id: idOf.get(move.id)!,
        stationId: move.stationId ?? '',
        at: move.at,
        quantityMilli: move.quantityMilli,
      };
      if (move.type === 'delivery')
        return {
          ...event,
          type: 'receipt',
          costMillikobo:
            move.landedKobo === null || move.landedKobo === undefined || move.quantityMilli <= 0n
              ? null
              : deliveredUnitCostMillikobo(move.landedKobo, move.quantityMilli),
        };
      if (move.type === 'reversal')
        return { ...event, type: 'reversal', reversesId: idOf.get(move.reversesId ?? '') };
      return { ...event, type: move.type, transferId: move.transferId };
    }),
  ).map((step) => ({ ...step, event: { ...step.event, id: step.event.id.slice(2) } }));
}

/**
 * RPT-05: what fuel cost that a shift sold, from its entries in the tank ledger; null when that is not known. Litres
 * sold without any entry have no cost: they did not cost ₦0.
 */
export function soldFuelCost(
  soldMilli: bigint,
  entries: readonly Pick<StockStep, 'valueKobo'>[],
): bigint | null {
  if (entries.length === 0 && soldMilli !== 0n) return null;
  let costKobo = 0n;
  for (const { valueKobo } of entries) {
    if (valueKobo === null) return null;
    costKobo -= valueKobo;
  }
  return costKobo;
}

// ---------------------------------------------------------------------------------------------------
// The station's profit and loss (EXP1-05)

/** What is null was not recorded at the station in the period: it is in no sum, and never shown as ₦0. */
export interface StationProfitInput {
  /** Null without a shift that closed. */
  fuel: MarginSales | null;
  /** Null without a till. */
  shop: MarginSales | null;
  /** Approved expenses by category, in the order they are shown. */
  expenses: readonly { name: string; amountKobo: bigint | null }[];
  /** Goods written off, at cost, above zero. */
  writeOffsKobo: bigint | null;
  /** What the counts found, at cost: below zero is missing goods. */
  countDifferencesKobo: bigint | null;
  /** The tanks' loss (below zero) or gain by the dips, at cost. */
  fuelDifferenceKobo: bigint | null;
  /** Goods and fuel sent to another tank or station that did not arrive, at cost, above zero. */
  lostOnTheWayKobo: bigint | null;
  /** Shop stock whose value changed without moving: `stockCorrection` added up. */
  costCorrectionsKobo: bigint | null;
}

export type ProfitLineKey =
  | 'fuel_sales'
  | 'shop_sales'
  | 'uncosted_sales'
  | 'fuel_cost'
  | 'shop_cost'
  | 'gross_margin'
  | `expense:${string}`
  | 'write_offs'
  | 'count_differences'
  | 'fuel_difference'
  | 'lost_on_the_way'
  | 'cost_corrections'
  | 'profit';

/** One line, with its sign: what it adds to the profit or takes off it. */
export interface ProfitLine {
  key: ProfitLineKey;
  label: string;
  /** Null when it was not recorded, or its cost is not known. */
  amountKobo: bigint | null;
}

const negative = (value: bigint | null) => (value === null ? null : -value);

/**
 * EXP1-05, RPT-05: the margin, less the expenses, the write-offs, the count differences and the fuel lost, each
 * on its own line. Every line before "Gross margin" adds up to it, and every line after it to the profit. Without a
 * margin there is no profit either: expenses alone are no result.
 */
export function stationProfit(input: StationProfitInput): ProfitLine[] {
  const recorded = [input.fuel, input.shop].filter((each) => each !== null);
  const both = recorded.length === 0 ? null : marginOf(addMarginSales(recorded));
  const salesOf = (sales: MarginSales | null) => sales && marginOf(sales).salesKobo;
  const costOf = (sales: MarginSales | null) => sales && negative(marginOf(sales).costKobo);
  const marginKobo = both?.marginKobo ?? null;
  const after: ProfitLine[] = [
    ...input.expenses.map((each): ProfitLine => ({
      key: `expense:${each.name}`,
      label: `Expense: ${each.name}`,
      amountKobo: negative(each.amountKobo),
    })),
    { key: 'write_offs', label: 'Shop write-offs', amountKobo: negative(input.writeOffsKobo) },
    {
      key: 'count_differences',
      label: 'Stock count differences',
      amountKobo: input.countDifferencesKobo,
    },
    {
      key: 'fuel_difference',
      label: 'Fuel loss or gain in the tanks',
      amountKobo: input.fuelDifferenceKobo,
    },
    {
      key: 'lost_on_the_way',
      label: 'Sent to another tank or station and not arrived',
      amountKobo: negative(input.lostOnTheWayKobo),
    },
    {
      key: 'cost_corrections',
      label: 'Shop cost corrections',
      amountKobo: input.costCorrectionsKobo,
    },
  ];
  return [
    { key: 'fuel_sales', label: 'Fuel sales', amountKobo: salesOf(input.fuel) },
    { key: 'shop_sales', label: 'Shop sales without VAT', amountKobo: salesOf(input.shop) },
    {
      key: 'uncosted_sales',
      label: 'Left out: sales with no cost',
      amountKobo: both && -both.uncostedSalesKobo,
    },
    { key: 'fuel_cost', label: 'Cost of fuel sold', amountKobo: costOf(input.fuel) },
    { key: 'shop_cost', label: 'Cost of shop goods sold', amountKobo: costOf(input.shop) },
    { key: 'gross_margin', label: 'Gross margin', amountKobo: marginKobo },
    ...after,
    {
      key: 'profit',
      label: 'Left after these',
      amountKobo:
        marginKobo === null ? null : marginKobo + sum(after.map((line) => line.amountKobo ?? 0n)),
    },
  ];
}
