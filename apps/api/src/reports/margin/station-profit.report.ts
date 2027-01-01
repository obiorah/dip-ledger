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
import { stationsWithCosts } from './margin-access.js';
import {
  fuelFigures,
  goodsLostOnTheWay,
  productNames,
  shopFigures,
  type Period,
} from './margin-figures.js';

/** More stations than this would not fit side by side on a page: then each has lines of its own. */
const SIDE_BY_SIDE = 5;

const sum = (values: readonly bigint[]) => values.reduce((total, value) => total + value, 0n);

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
      const read = [];
      for (const station of mine)
        read.push({
          name: station.name,
          ...(await readStation(tx, station, { from, to }, categories)),
        });
      const everyStation = totalInput(read.map((each) => each.input));
      // Every station has the same lines, so they read side by side: an expense one has and another has not is ₦0.
      const names = everyStation.expenses.map((each) => each.name);
      const linesOf = (input: StationProfitInput) =>
        stationProfit({
          ...input,
          expenses: names.map((name) => ({
            name,
            amountKobo: sum(
              input.expenses.filter((each) => each.name === name).map((each) => each.amountKobo),
            ),
          })),
        });
      const blocks = [
        ...read.map(({ name, input }) => ({ name, lines: linesOf(input) })),
        ...(read.length > 1 ? [{ name: 'All stations', lines: linesOf(everyStation) }] : []),
      ];
      const tankDaysOut = read.reduce((all, each) => all + each.tankDaysOut, 0);
      const uncostedLosses = read.reduce((all, each) => all + each.uncostedLosses, 0);
      return {
        ...table(blocks, read.length <= SIDE_BY_SIDE),
        totals: null,
        notes: [
          ...marginNotes({
            sales: addMarginSales([everyStation.fuel, everyStation.shop]),
            openShifts: read.reduce((all, each) => all + each.openShifts, 0),
            openTills: read.reduce((all, each) => all + each.openTills, 0),
            endsToday: to === today,
            deliveriesWithoutCost: read.flatMap((each) => each.deliveriesWithoutCost),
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
  deliveriesWithoutCost: { station: string; product: string; count: number }[];
}

async function readStation(
  tx: TenantTx,
  station: { id: string; name: string },
  period: Period,
  categories: ReadonlyMap<string, string>,
): Promise<StationRead> {
  const fuel = await fuelFigures(tx, station.id, period, { losses: true });
  const shop = await shopFigures(tx, station.id, period);
  const goodsLost = await goodsLostOnTheWay(tx, station.id, period);
  const spent = await expenseFigures(tx, { stationIds: [station.id], ...period });
  const names = await productNames(
    tx,
    fuel.deliveriesWithoutCost.map((line) => line.productId),
  );
  return {
    input: {
      fuel: addMarginSales(fuel.sales),
      shop: addMarginSales(shop.sales),
      expenses: spent.byCategory
        .map((row) => ({
          name: categories.get(row.categoryId!) ?? 'Other',
          amountKobo: BigInt(row.approvedKobo),
        }))
        .filter((row) => row.amountKobo !== 0n),
      writeOffsKobo: sum(shop.stock.map((item) => item.writeOffsKobo)),
      countDifferencesKobo: sum(shop.stock.map((item) => item.countDifferencesKobo)),
      fuelDifferenceKobo: fuel.differenceKobo,
      lostOnTheWayKobo: fuel.lostOnTheWayKobo + goodsLost,
      costCorrectionsKobo: sum(shop.stock.map((item) => item.correctionsKobo)),
    },
    openShifts: fuel.openShifts,
    openTills: shop.openTills,
    tankDaysOut: fuel.tankDaysOut,
    uncostedLosses: fuel.uncostedLosses + shop.uncostedLosses,
    deliveriesWithoutCost: fuel.deliveriesWithoutCost.map(({ productId, count }) => ({
      station: station.name,
      product: names.get(productId)!.name,
      count,
    })),
  };
}

/** Every station together, its expenses by category name in A to Z order. */
function totalInput(inputs: readonly StationProfitInput[]): StationProfitInput {
  const total = (
    key: {
      [K in keyof StationProfitInput]: StationProfitInput[K] extends bigint ? K : never;
    }[keyof StationProfitInput],
  ) => sum(inputs.map((input) => input[key]));
  const expenses = new Map<string, bigint>();
  for (const { name, amountKobo } of inputs.flatMap((input) => input.expenses))
    expenses.set(name, (expenses.get(name) ?? 0n) + amountKobo);
  return {
    fuel: addMarginSales(inputs.map((input) => input.fuel)),
    shop: addMarginSales(inputs.map((input) => input.shop)),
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
          amount: line.amountKobo.toString(),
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
        blocks.map((block, m) => [`amount${m}`, block.lines[n]!.amountKobo.toString()]),
      ),
    })),
  };
}
