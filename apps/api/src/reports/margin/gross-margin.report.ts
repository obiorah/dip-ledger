import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { TenantDatabase } from '@dip-ledger/db';
import { addMarginSales, marginOf, type MarginSales } from '@dip-ledger/domain';
import type { ReportColumn, ReportRow } from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { tenantContext } from '../../staff/staff-access.js';
import { ReportRegistry, type ReportBody, type ReportContext } from '../report-registry.js';
import { COSTS, stationsWithCosts } from './margin-access.js';
import { uncostedWarning, type UncostedStation } from './uncosted.js';
import { fuelFigures, productNames, shopFigures, type ProductSales } from './margin-figures.js';

const COLUMNS: ReportColumn[] = [
  { key: 'station', label: 'Station', type: 'text' },
  { key: 'product', label: 'Product', type: 'text' },
  { key: 'sold', label: 'Sold', type: 'quantity' },
  { key: 'unit', label: 'Unit', type: 'text' },
  { key: 'sales', label: 'Sales without VAT (₦)', type: 'naira' },
  { key: 'cost', label: 'Cost of sales (₦)', type: 'naira' },
  { key: 'margin', label: 'Gross margin (₦)', type: 'naira' },
  { key: 'share', label: 'Margin', type: 'share' },
  { key: 'uncosted', label: 'Sales with no cost (₦)', type: 'naira' },
];

const text = (value: bigint | null) => (value === null ? null : value.toString());

function figures(sales: MarginSales) {
  const margin = marginOf(sales);
  return {
    sales: text(margin.salesKobo),
    cost: text(margin.costKobo),
    margin: text(margin.marginKobo),
    share: text(margin.marginShare),
    uncosted: text(margin.uncostedSalesKobo),
  };
}

interface WithoutCost {
  station: string;
  product: string;
  count: number;
}

/** The sentences both margin reports say under their table. */
export function marginNotes(of: {
  sales: MarginSales;
  openShifts: number;
  openTills: number;
  endsToday: boolean;
  deliveriesWithoutCost: readonly WithoutCost[];
  arrivalsWithoutCost: readonly WithoutCost[];
}): string[] {
  const { salesKobo, uncostedSalesKobo } = marginOf(of.sales);
  const open = [
    of.openShifts > 0 ? `${of.openShifts} shift${of.openShifts === 1 ? '' : 's'}` : null,
    of.openTills > 0 ? `${of.openTills} till${of.openTills === 1 ? '' : 's'}` : null,
  ].filter(Boolean);
  return [
    ...(open.length > 0
      ? [
          `Not final: ${open.join(' and ')} still open. The fuel of an open shift is not in these figures yet.`,
        ]
      : of.endsToday
        ? ['Not final: today is not over, and a late upload can still add to it.']
        : []),
    ...(salesKobo !== 0n && uncostedSalesKobo === 0n ? ['Every sale here has a cost.'] : []),
    ...of.deliveriesWithoutCost.map(
      ({ station, product, count }) =>
        `Cost missing on ${count} ${count === 1 ? 'delivery' : 'deliveries'} of ${product} at ${station}: the last known cost is used until it is entered.`,
    ),
    ...of.arrivalsWithoutCost.map(
      ({ station, product, count }) =>
        `Cost missing on ${count} transfer${count === 1 ? '' : 's'} of ${product} that arrived at ${station}, as the sending station had no cost for it: the last known cost is used until it is entered there.`,
    ),
    'Each sale is costed at the average cost at the time it was made; something brought back takes its own cost back.',
    'Sales are without the VAT owed on them, and costs are as typed, VAT included, so the margin is not shown too high.',
  ];
}

/** RPT-05: gross margin by station and product, fuel and shop, for owners and accountants. */
@Injectable()
export class GrossMarginReport implements OnModuleInit {
  constructor(
    private readonly registry: ReportRegistry,
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      key: 'gross-margin',
      title: 'Gross margin',
      description:
        'Sales, their cost and the margin of each product at each station. For owners and accountants.',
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
      const rows: ReportRow[] = [];
      const all: ProductSales[] = [];
      const deliveriesWithoutCost: WithoutCost[] = [];
      const arrivalsWithoutCost: WithoutCost[] = [];
      const uncosted: UncostedStation[] = [];
      let openShifts = 0;
      let openTills = 0;
      for (const station of mine) {
        const fuel = await fuelFigures(tx, station.id, { from, to }, { losses: false });
        const shop = await shopFigures(tx, station.id, { from, to });
        openShifts += fuel.openShifts;
        openTills += shop.openTills;
        const names = await productNames(tx, [
          ...[...fuel.sales, ...shop.sales].map((line) => line.productId),
          ...fuel.deliveriesWithoutCost.map((line) => line.productId),
          ...fuel.arrivalsWithoutCost.map((line) => line.productId),
        ]);
        for (const [found, lines] of [
          [deliveriesWithoutCost, fuel.deliveriesWithoutCost],
          [arrivalsWithoutCost, fuel.arrivalsWithoutCost],
        ] as const)
          for (const { productId, count } of lines)
            found.push({ station: station.name, product: names.get(productId)!.name, count });
        uncosted.push({
          station,
          fuel: addMarginSales(fuel.sales),
          shop: addMarginSales(shop.sales),
          deliveries: fuel.deliveriesWithoutCost,
        });
        // Fuel first, then the shop, each by name.
        for (const lines of [fuel.sales, shop.sales])
          for (const line of lines
            .filter((each) => each.quantityMilli !== 0n || marginOf(each).salesKobo !== 0n)
            .sort(
              (a, b) =>
                names.get(a.productId)!.name.localeCompare(names.get(b.productId)!.name) ||
                a.productId.localeCompare(b.productId),
            )) {
            const { name, unit } = names.get(line.productId)!;
            all.push(line);
            rows.push({
              station: station.name,
              product: name,
              sold: line.quantityMilli.toString(),
              unit,
              ...figures(line),
            });
          }
      }
      const total = addMarginSales(all);
      return {
        columns: COLUMNS,
        rows,
        totals: rows.length === 0 ? null : { station: 'Total', ...figures(total) },
        warnings: uncostedWarning(
          uncosted,
          { from, to },
          'They are left out of the cost and the margin, so the margin is not of all sales.',
        ),
        notes: marginNotes({
          sales: total,
          openShifts,
          openTills,
          endsToday: to === today,
          deliveriesWithoutCost,
          arrivalsWithoutCost,
        }),
      };
    });
  }
}
