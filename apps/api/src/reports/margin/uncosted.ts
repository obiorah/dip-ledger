import {
  addMarginSales,
  formatShare,
  marginOf,
  shareOf,
  type MarginSales,
} from '@dip-ledger/domain';
import type { ReportWarning } from '@dip-ledger/contracts';
import type { FuelFigures, Period } from './margin-figures.js';

/** What a margin report knows of a station's sales with no cost. */
export interface UncostedStation {
  station: { id: string; name: string };
  fuel: MarginSales | null;
  shop: MarginSales | null;
  deliveries: FuelFigures['deliveriesWithoutCost'];
}

/** Its share in words: never "0.00%" for something, nor a share of sales that came back. */
function shareText(part: bigint, whole: bigint): string {
  const share = shareOf(part, whole);
  if (share === null || share < 0n || share > 10_000n) return 'Some';
  return share === 0n ? 'Less than 0.01%' : formatShare(share);
}

/**
 * RPT-05 (CTO, 1 Jan 2027): sales with no cost are in no margin, so a margin report says so above its table, with
 * their share and a link to where the cost is missing: a station's deliveries, or its shop goods that never came in at
 * a price. `meaning` is what it does to the report.
 */
export function uncostedWarning(
  stations: readonly UncostedStation[],
  { from, to }: Period,
  meaning: string,
): ReportWarning[] {
  const { salesKobo, uncostedSalesKobo } = marginOf(
    addMarginSales(
      stations.flatMap(({ fuel, shop }) => [fuel, shop].filter((each) => each !== null)),
    ),
  );
  const missing = (sales: MarginSales | null) => sales !== null && sales.uncostedSalesKobo !== 0n;
  const without = stations.filter(({ fuel, shop }) => missing(fuel) || missing(shop));
  if (without.length === 0) return [];
  return [
    {
      text: `Cost missing: ${shareText(uncostedSalesKobo, salesKobo)} of sales have no cost. ${meaning} A sale has a cost once a delivery or goods receipt from before it does.`,
      links: without.flatMap(({ station, fuel, shop, deliveries }) => [
        ...(missing(fuel) ? [deliveriesLink(station, deliveries, { from, to })] : []),
        ...(missing(shop)
          ? [
              {
                label: `Shop goods with no cost at ${station.name}`,
                path: `/stock?${new URLSearchParams({ tab: 'stock', station: station.id, cost: 'missing' }).toString()}`,
              },
            ]
          : []),
      ]),
    },
  ];
}

/** The deliveries with no cost, from the first of them; all of the period when the fuel never had a delivery. */
function deliveriesLink(
  station: { id: string; name: string },
  deliveries: UncostedStation['deliveries'],
  { from, to }: Period,
) {
  const since = deliveries.map((each) => each.since).sort()[0];
  const query = new URLSearchParams({
    station: station.id,
    from: since ?? from,
    to,
    ...(since ? { cost: 'missing' } : {}),
  });
  return {
    label: `${since ? 'Deliveries with no cost' : 'Deliveries'} at ${station.name}`,
    path: `/deliveries?${query.toString()}`,
  };
}
