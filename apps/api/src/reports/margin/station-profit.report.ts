import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { expenseCategories, type TenantDatabase, type TenantTx } from '@dip-ledger/db';
import {
  addMarginSales,
  stationProfit,
  type ProfitLine,
  type StationProfitInput,
} from '@dip-ledger/domain';
import type { ReportColumn, ReportRow } from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { expenseFigures } from '../../expenses/expense-totals.js';
import { tenantContext } from '../../staff/staff-access.js';
import { ReportRegistry, type ReportBody, type ReportContext } from '../report-registry.js';
import { marginNotes } from './gross-margin.report.js';
import { COSTS, stationsWithCosts } from './margin-access.js';
import {
  fuelFigures,
  goodsLostOnTheWay,
  productNames,
  shopFigures,
  type FuelFigures,
  type Period,
} from './margin-figures.js';
import { uncostedWarning } from './uncosted.js';

/** More stations than this would not fit side by side on a page: then each has lines of its own. */
const SIDE_BY_SIDE = 5;

const sum = (values: readonly bigint[]) => values.reduce((total, value) => total + value, 0n);

/** What is recorded, added up; null when nothing is, as that is not ₦0. */
function known(values: readonly (bigint | null)[]): bigint | null {
  const recorded = values.filter((value) => value !== null);
  return recorded.length === 0 ? null : sum(recorded);
}

/** EXP1-05, RPT-05: each station's margin, less its expenses, write-offs, differences and fuel lost. */
@Injectable()
export class StationProfitReport implements OnModuleInit {
  constructor(
    private readonly registry: ReportRegistry,
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      key: 'station-profit',
      title: 'Station profit and loss',
      description:
        'Gross margin less expenses, write-offs, count differences and fuel lost. For owners and accountants.',
      group: 'Sales and cash',
      kind: 'cash',
      features: ['forecourt.shifts', 'mart.pos'],
      permission: COSTS,
      build: (context) => this.build(context),
    });
  }

  async build({ auth, stations, from, to, today }: ReportContext): Promise<ReportBody> {
    const mine = stationsWithCosts(auth, stations);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const categories = new Map(
        (
          await tx
            .select({ id: expenseCategories.id, name: expenseCategories.name })
            .from(expenseCategories)
        ).map((row) => [row.id, row.name]),
      );
      const read: ({ station: (typeof mine)[number] } & StationRead)[] = [];
      for (const station of mine)
        read.push({
          station,
          ...(await readStation(tx, station, { from, to }, categories)),
        });
      const everyStation = totalInput(read.map((each) => each.input));
      // Every station has the same lines, so they read side by side: an expense one has and another has not is
      // not recorded there.
      const names = everyStation.expenses
        .filter((each) => each.amountKobo !== 0n)
        .map((each) => each.name);
      const linesOf = (input: StationProfitInput) =>
        stationProfit({
          ...input,
          expenses: names.map((name) => ({
            name,
            amountKobo: known(
              input.expenses.filter((each) => each.name === name).map((each) => each.amountKobo),
            ),
          })),
        });
      const blocks = [
        ...read.map(({ station, input }) => ({ name: station.name, lines: linesOf(input) })),
        ...(read.length > 1 ? [{ name: 'All stations', lines: linesOf(everyStation) }] : []),
      ];
      const tankDaysOut = read.reduce((all, each) => all + each.tankDaysOut, 0);
      const withoutCost = (
        of: (one: (typeof read)[number]) => { productId: string; count: number }[],
      ) =>
        read.flatMap((one) =>
          of(one).map(({ productId, count }) => ({
            station: one.station.name,
            product: one.products.get(productId)!.name,
            count,
          })),
        );
      const uncostedLosses = read.reduce((all, each) => all + each.uncostedLosses, 0);
      return {
        ...table(blocks, read.length <= SIDE_BY_SIDE),
        totals: null,
        warnings: uncostedWarning(
          read.map(({ station, input, missing }) => ({
            station,
            fuel: input.fuel,
            shop: input.shop,
            deliveries: missing,
          })),
          { from, to },
          'They are left out, while every expense is taken off, so “Left after these” is not the real result.',
        ),
        notes: [
          ...marginNotes({
            sales: addMarginSales(
              [everyStation.fuel, everyStation.shop].filter((each) => each !== null),
            ),
            openShifts: read.reduce((all, each) => all + each.openShifts, 0),
            openTills: read.reduce((all, each) => all + each.openTills, 0),
            endsToday: to === today,
            deliveriesWithoutCost: withoutCost((one) => one.missing),
            arrivalsWithoutCost: withoutCost((one) => one.missingArrivals),
          }),
          ...(tankDaysOut > 0
            ? [
                `Fuel loss or gain leaves out ${tankDaysOut} tank day${tankDaysOut === 1 ? '' : 's'} with a dip missing or a shift not closed.`,
              ]
            : []),
          ...(uncostedLosses > 0
            ? [
                `${uncostedLosses} loss${uncostedLosses === 1 ? ' is' : 'es are'} of goods or fuel with no cost, and in no line.`,
              ]
            : []),
          'Only approved expenses are taken off. Salaries, loans and anything not recorded in Dip Ledger are not in this report.',
        ],
      };
    });
  }
}

interface StationRead {
  input: StationProfitInput;
  openShifts: number;
  openTills: number;
  tankDaysOut: number;
  uncostedLosses: number;
  missing: FuelFigures['deliveriesWithoutCost'];
  missingArrivals: FuelFigures['arrivalsWithoutCost'];
  products: Awaited<ReturnType<typeof productNames>>;
}

async function readStation(
  tx: TenantTx,
  station: { id: string },
  period: Period,
  categories: ReadonlyMap<string, string>,
): Promise<StationRead> {
  const fuel = await fuelFigures(tx, station.id, period, { losses: true });
  const shop = await shopFigures(tx, station.id, period);
  const goodsLost = await goodsLostOnTheWay(tx, station.id, period);
  const spent = await expenseFigures(tx, { stationIds: [station.id], ...period });
  const products = await productNames(
    tx,
    [...fuel.deliveriesWithoutCost, ...fuel.arrivalsWithoutCost].map((line) => line.productId),
  );
  return {
    input: {
      fuel: fuel.closedShifts > 0 ? addMarginSales(fuel.sales) : null,
      shop: shop.recorded.sales ? addMarginSales(shop.sales) : null,
      expenses: spent.byCategory.map((row) => ({
        name: categories.get(row.categoryId!) ?? 'Other',
        amountKobo: BigInt(row.approvedKobo),
      })),
      writeOffsKobo: shop.recorded.writeOffs
        ? sum(shop.stock.map((item) => item.writeOffsKobo))
        : null,
      countDifferencesKobo: shop.recorded.counts
        ? sum(shop.stock.map((item) => item.countDifferencesKobo))
        : null,
      fuelDifferenceKobo: fuel.differenceKobo,
      lostOnTheWayKobo: known([fuel.lostOnTheWayKobo, goodsLost.kobo]),
      costCorrectionsKobo: shop.recorded.moves
        ? sum(shop.stock.map((item) => item.correctionsKobo))
        : null,
    },
    openShifts: fuel.openShifts,
    openTills: shop.openTills,
    tankDaysOut: fuel.tankDaysOut,
    uncostedLosses: fuel.uncostedLosses + shop.uncostedLosses + goodsLost.uncosted,
    missing: fuel.deliveriesWithoutCost,
    missingArrivals: fuel.arrivalsWithoutCost,
    products,
  };
}

/** Every station together, its expenses by category name in A to Z order. */
function totalInput(inputs: readonly StationProfitInput[]): StationProfitInput {
  const total = (
    key: {
      [K in keyof StationProfitInput]: StationProfitInput[K] extends bigint | null ? K : never;
    }[keyof StationProfitInput],
  ) => known(inputs.map((input) => input[key]));
  const expenses = new Map<string, bigint>();
  for (const { name, amountKobo } of inputs.flatMap((input) => input.expenses))
    expenses.set(name, (expenses.get(name) ?? 0n) + (amountKobo ?? 0n));
  const sales = (of: 'fuel' | 'shop') => {
    const recorded = inputs.map((input) => input[of]).filter((each) => each !== null);
    return recorded.length === 0 ? null : addMarginSales(recorded);
  };
  return {
    fuel: sales('fuel'),
    shop: sales('shop'),
    expenses: [...expenses]
      .map(([name, amountKobo]) => ({ name, amountKobo }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    writeOffsKobo: total('writeOffsKobo'),
    countDifferencesKobo: total('countDifferencesKobo'),
    fuelDifferenceKobo: total('fuelDifferenceKobo'),
    lostOnTheWayKobo: total('lostOnTheWayKobo'),
    costCorrectionsKobo: total('costCorrectionsKobo'),
  };
}

/** A column for each station, or, for many stations, a line for each station and figure. */
function table(
  blocks: readonly { name: string; lines: readonly ProfitLine[] }[],
  sideBySide: boolean,
): { columns: ReportColumn[]; rows: ReportRow[] } {
  if (!sideBySide)
    return {
      columns: [
        { key: 'station', label: 'Station', type: 'text' },
        { key: 'line', label: 'Line', type: 'text' },
        { key: 'amount', label: 'Amount (₦)', type: 'naira' },
      ],
      rows: blocks.flatMap((block) =>
        block.lines.map((line) => ({
          station: block.name,
          line: line.label,
          amount: line.amountKobo?.toString() ?? null,
        })),
      ),
    };
  return {
    columns: [
      { key: 'line', label: 'Line', type: 'text' },
      ...blocks.map((block, n): ReportColumn => ({
        key: `amount${n}`,
        label: `${block.name} (₦)`,
        type: 'naira',
      })),
    ],
    rows: blocks[0]!.lines.map((line, n) => ({
      line: line.label,
      ...Object.fromEntries(
        blocks.map((block, m) => [`amount${m}`, block.lines[n]!.amountKobo?.toString() ?? null]),
      ),
    })),
  };
}
