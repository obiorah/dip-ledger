// SET-10 to SET-13: the presentational parts of prices. Which price is in force comes from the shared
// rule in packages/domain (BR-PRC-01).
import { formatNaira, nextPriceChange, priceInForce } from '@dip-ledger/domain';
import { naira, priceRecords, type CurrentPrices, type PriceHistory } from '../lib/setup';
import { formatLagos } from '../lib/time';

export interface ReturnTarget {
  productId: string;
  unitId: string | null;
  stationId: string;
  label: string;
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
                  {station && own && station.mayReturnToCompanyPrice ? (
                    <button
                      type="button"
                      className="link"
                      onClick={() =>
                        onReturn({
                          productId: product.id,
                          unitId,
                          stationId: station.id,
                          label: `${label} at ${station.name}`,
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

export function PriceHistoryTable({ changes }: { changes: PriceHistory['changes'] }) {
  if (changes.length === 0) return <p>No prices match.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>From</th>
          <th>Product</th>
          <th>Where</th>
          <th>Old price</th>
          <th>New price</th>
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
            <td>{change.oldPriceKobo === null ? 'None' : naira(change.oldPriceKobo)}</td>
            <td>{naira(change.priceKobo)}</td>
            <td>
              {change.setBy ?? 'Unknown'} <div className="muted">{formatLagos(change.setAt)}</div>
            </td>
            <td>
              {change.endsAt ? formatLagos(change.endsAt) : ''}
              {change.endedBy ? <div className="muted">by {change.endedBy}</div> : null}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
