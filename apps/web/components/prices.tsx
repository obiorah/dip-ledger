// SET-10 to SET-13: the presentational parts of prices. Which price is in force comes from the shared
// rule in packages/domain (BR-PRC-01).
import { formatNaira, nextPriceChange, priceInForce } from '@dip-ledger/domain';
import {
  naira,
  priceRecords,
  type CurrentPrices,
  type PriceHistory,
  type PriceRow,
} from '../lib/setup';
import { formatLagos } from '../lib/time';
import { ConfirmDialog, type Question } from './Confirm';
import { Card, DataTable, type Column } from './ui';

export interface ReturnTarget {
  productId: string;
  unitId: string | null;
  stationId: string;
  label: string;
  /** The station has its own price now, so it ends. */
  ends: boolean;
  /** The station's scheduled prices, which are cancelled too. */
  scheduled: PriceRow[];
}

/** Prices that have not started yet, soonest first. */
function scheduledPrices(current: CurrentPrices): PriceRow[] {
  return current.prices
    .filter((price) => new Date(price.effectiveAt) > new Date(current.now))
    .sort((a, b) => a.effectiveAt.localeCompare(b.effectiveAt));
}

function period(price: PriceRow): string {
  const start = `${naira(price.priceKobo)} from ${formatLagos(price.effectiveAt)}`;
  return price.endsAt ? `${start} to ${formatLagos(price.endsAt)}` : start;
}

interface PriceLine {
  product: CurrentPrices['products'][number];
  unitId: string | null;
  label: string;
  per: string;
}

/** Price now, and the next change, for the company and for each station. */
export function PriceTable({
  current,
  onReturn,
}: {
  current: CurrentPrices;
  /** Without it the table only shows the prices. */
  onReturn?: (target: ReturnTarget) => void;
}) {
  const records = priceRecords(current.prices);
  const now = new Date(current.now);
  const toCome = scheduledPrices(current);
  const rows: PriceLine[] = current.products.flatMap((product) => [
    { product, unitId: null as string | null, label: product.name, per: product.unit },
    ...product.packs.map((pack) => ({
      product,
      unitId: pack.id as string | null,
      label: `${product.name}, ${pack.name}`,
      per: pack.name,
    })),
  ]);
  const cell = (
    { product, unitId, label }: PriceLine,
    station: CurrentPrices['stations'][number] | null,
  ) => {
    const stationId = station?.id ?? null;
    const price = priceInForce(records, product.id, stationId, now, unitId);
    const change = nextPriceChange(records, product.id, stationId, now, unitId);
    const own = price !== null && price.stationId !== null;
    const scheduled = station
      ? toCome.filter(
          (one) =>
            one.productId === product.id && one.unitId === unitId && one.stationId === station.id,
        )
      : [];
    return (
      <div className="price-cell">
        {price ? <strong>₦{formatNaira(price.priceKobo)}</strong> : 'No price'}
        {station && price ? (
          <div className="muted">{own ? 'Station price' : 'Company price'}</div>
        ) : null}
        {change ? (
          <div className="muted">
            {change.price
              ? `₦${formatNaira(change.price.priceKobo)} from ${formatLagos(change.at.toISOString())}`
              : `Ends ${formatLagos(change.at.toISOString())}`}
          </div>
        ) : null}
        {onReturn && station?.mayReturnToCompanyPrice && (own || scheduled.length > 0) ? (
          <button
            type="button"
            className="btn alt return-price"
            aria-label={`Return ${label} at ${station.name} to the company price`}
            onClick={() =>
              onReturn({
                productId: product.id,
                unitId,
                stationId: station.id,
                label: `${label} at ${station.name}`,
                ends: own,
                scheduled,
              })
            }
          >
            Return to company price
          </button>
        ) : null}
      </div>
    );
  };
  const columns: Column<PriceLine>[] = [
    {
      label: 'Product',
      title: true,
      cell: ({ label, per }) => (
        <>
          {label} <span className="muted">per {per}</span>
        </>
      ),
    },
    { label: 'Company price', cell: (row) => cell(row, null) },
    ...current.stations.map((station) => ({
      label: station.name,
      cell: (row: PriceLine) => cell(row, station),
    })),
  ];
  return (
    <DataTable
      columns={columns}
      rows={rows}
      rowKey={({ product, unitId }) => `${product.id}-${unitId ?? ''}`}
      caption="Prices"
      empty="No products to price yet."
    />
  );
}

/** SET-10: what returning to the company price will do, with every scheduled price it cancels. */
export function returnQuestion(target: ReturnTarget): Question {
  return {
    text: `Return ${target.label} to the company price?`,
    yes: 'Return to company price',
    no: 'Keep as it is',
    detail: (
      <>
        <p>
          {target.ends
            ? 'The station’s own price ends now and the company price applies.'
            : 'The station stays on the company price.'}
        </p>
        {target.scheduled.length > 0 ? (
          <>
            <p>These scheduled prices will be cancelled:</p>
            <ul>
              {target.scheduled.map((price) => (
                <li key={price.id}>{period(price)}</li>
              ))}
            </ul>
          </>
        ) : null}
      </>
    ),
  };
}

/** SET-10: the question before returning to the company price, in the shared dialog (README section 8). */
export function ReturnDialog({
  target,
  onConfirm,
  onClose,
}: {
  target: ReturnTarget;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <ConfirmDialog
      question={returnQuestion(target)}
      onAnswer={(yes) => (yes ? onConfirm() : onClose())}
    />
  );
}

/** SET-10: cancelling a scheduled price asks first, with today's words. */
export function cancelQuestion(label: string): Question {
  return { text: `Cancel this scheduled price? ${label}`, yes: 'Cancel the price' };
}

/** SET-10: the prices still to come. One can be cancelled until it starts. */
export function ScheduledPrices({
  current,
  onCancel,
}: {
  current: CurrentPrices;
  onCancel: (id: string, label: string) => void;
}) {
  const scheduled = scheduledPrices(current);
  if (scheduled.length === 0) return null;
  // SET-10 (ADR 0007, item 11): a station manager cancels their own station's scheduled prices too.
  const mayCancel = (stationId: string | null) =>
    current.maySet ||
    (stationId !== null &&
      current.stations.some((one) => one.id === stationId && one.mayReturnToCompanyPrice));
  const anyCancel = scheduled.some((price) => mayCancel(price.stationId));
  const nameOf = (price: PriceRow) => {
    const product = current.products.find((one) => one.id === price.productId);
    const pack = product?.packs.find((one) => one.id === price.unitId)?.name;
    return [product?.name, pack].filter(Boolean).join(', ');
  };
  const whereOf = (price: PriceRow) =>
    price.stationId === null
      ? 'Company'
      : (current.stations.find((one) => one.id === price.stationId)?.name ?? 'A closed station');
  const columns: Column<PriceRow>[] = [
    { label: 'Product', title: true, cell: nameOf },
    { label: 'Where', cell: whereOf },
    { label: 'Price', cell: period },
  ];
  if (anyCancel)
    columns.push({
      label: 'Cancel',
      action: true,
      cell: (price) => {
        if (!mayCancel(price.stationId)) return null;
        const label = `${nameOf(price)} (${whereOf(price)}), ${period(price)}`;
        return (
          <button
            type="button"
            className="btn alt danger-text"
            aria-label={`Cancel the scheduled price: ${label}`}
            onClick={() => onCancel(price.id, label)}
          >
            Cancel
          </button>
        );
      },
    });
  return (
    <Card title="Scheduled prices" sub="A scheduled price can be cancelled until it starts.">
      <DataTable
        columns={columns}
        rows={scheduled}
        rowKey={(price) => price.id}
        caption="Scheduled prices"
        empty="No prices are scheduled."
      />
    </Card>
  );
}

type Change = PriceHistory['changes'][number];

export function PriceHistoryTable({ changes }: { changes: PriceHistory['changes'] }) {
  const columns: Column<Change>[] = [
    { label: 'From', title: true, cell: (change) => formatLagos(change.effectiveAt) },
    {
      label: 'Product',
      cell: (change) => (
        <>
          {change.product} <span className="muted">per {change.unit}</span>
        </>
      ),
    },
    { label: 'Where', cell: (change) => change.station ?? 'Company' },
    {
      label: 'Old price',
      figure: true,
      cell: (change) => (change.oldPriceKobo === null ? 'None' : naira(change.oldPriceKobo)),
    },
    { label: 'New price', figure: true, cell: (change) => naira(change.priceKobo) },
    {
      label: 'Set by',
      cell: (change) => (
        <>
          {change.setBy ?? 'Unknown'} <div className="muted">{formatLagos(change.setAt)}</div>
        </>
      ),
    },
    {
      label: 'Ends',
      cell: (change) =>
        change.cancelledAt ? (
          <div>
            Cancelled before it started
            <div className="muted">
              by {change.cancelledBy ?? 'Unknown'}, {formatLagos(change.cancelledAt)}
            </div>
          </div>
        ) : (
          <>
            {change.endsAt ? formatLagos(change.endsAt) : ''}
            {change.endedBy ? <div className="muted">by {change.endedBy}</div> : null}
          </>
        ),
    },
  ];
  return (
    <DataTable
      columns={columns}
      rows={changes}
      rowKey={(change) => change.id}
      caption="Price history"
      empty="No prices match."
    />
  );
}
