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

/** Price now, and the next change, for the company and for each station. */
export function PriceTable({
  current,
  onReturn,
}: {
  current: CurrentPrices;
  onReturn: (target: ReturnTarget) => void;
}) {
  const records = priceRecords(current.prices);
  const now = new Date(current.now);
  const toCome = scheduledPrices(current);
  const rows = current.products.flatMap((product) => [
    { product, unitId: null as string | null, label: product.name, per: product.unit },
    ...product.packs.map((pack) => ({
      product,
      unitId: pack.id as string | null,
      label: `${product.name}, ${pack.name}`,
      per: pack.name,
    })),
  ]);
  return (
    <table>
      <thead>
        <tr>
          <th>Product</th>
          <th>Company price</th>
          {current.stations.map((station) => (
            <th key={station.id}>{station.name}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ product, unitId, label, per }) => (
          <tr key={`${product.id}-${unitId ?? ''}`}>
            <td>
              {label} <span className="muted">per {per}</span>
            </td>
            {[null, ...current.stations].map((station) => {
              const stationId = station?.id ?? null;
              const price = priceInForce(records, product.id, stationId, now, unitId);
              const change = nextPriceChange(records, product.id, stationId, now, unitId);
              const own = price !== null && price.stationId !== null;
              const scheduled = station
                ? toCome.filter(
                    (one) =>
                      one.productId === product.id &&
                      one.unitId === unitId &&
                      one.stationId === station.id,
                  )
                : [];
              return (
                <td key={stationId ?? 'company'}>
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
                  {station?.mayReturnToCompanyPrice && (own || scheduled.length > 0) ? (
                    <button
                      type="button"
                      className="link"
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
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** SET-10: what returning to the company price will do, with every scheduled price it cancels. */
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
    <dialog
      ref={(element) => {
        if (element && !element.open) element.showModal();
      }}
      onClose={onClose}
      aria-labelledby="return-title"
    >
      <h2 id="return-title">Return {target.label} to the company price?</h2>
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
      <div className="row">
        <button type="button" onClick={onConfirm}>
          Return to company price
        </button>
        <button type="button" className="link" onClick={onClose}>
          Keep as it is
        </button>
      </div>
    </dialog>
  );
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
  return (
    <>
      <h2>Scheduled prices</h2>
      <table>
        <thead>
          <tr>
            <th>Product</th>
            <th>Where</th>
            <th>Price</th>
            {anyCancel ? <th /> : null}
          </tr>
        </thead>
        <tbody>
          {scheduled.map((price) => {
            const product = current.products.find((one) => one.id === price.productId);
            const pack = product?.packs.find((one) => one.id === price.unitId)?.name;
            const name = [product?.name, pack].filter(Boolean).join(', ');
            const where =
              price.stationId === null
                ? 'Company'
                : (current.stations.find((one) => one.id === price.stationId)?.name ??
                  'A closed station');
            return (
              <tr key={price.id}>
                <td>{name}</td>
                <td>{where}</td>
                <td>{period(price)}</td>
                {mayCancel(price.stationId) ? (
                  <td>
                    <button
                      type="button"
                      className="link"
                      onClick={() => onCancel(price.id, `${name} (${where}), ${period(price)}`)}
                    >
                      Cancel
                    </button>
                  </td>
                ) : anyCancel ? (
                  <td />
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}

export function PriceHistoryTable({ changes }: { changes: PriceHistory['changes'] }) {
  if (changes.length === 0) return <p>No prices match.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>From</th>
          <th>Product</th>
          <th>Where</th>
          <th className="num">Old price</th>
          <th className="num">New price</th>
          <th>Set by</th>
          <th>Ends</th>
        </tr>
      </thead>
      <tbody>
        {changes.map((change) => (
          <tr key={change.id}>
            <td>{formatLagos(change.effectiveAt)}</td>
            <td>
              {change.product} <span className="muted">per {change.unit}</span>
            </td>
            <td>{change.station ?? 'Company'}</td>
            <td className="num">
              {change.oldPriceKobo === null ? 'None' : naira(change.oldPriceKobo)}
            </td>
            <td className="num">{naira(change.priceKobo)}</td>
            <td>
              {change.setBy ?? 'Unknown'} <div className="muted">{formatLagos(change.setAt)}</div>
            </td>
            <td>
              {change.cancelledAt ? (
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
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
