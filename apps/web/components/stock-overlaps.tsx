'use client';

// INV-04, INV-05 (CTO, 29 Dec): whoever approves a count or a receipt is warned when the two overlap: an item
// was counted while goods of it waited for approval. Both quantities are shown, as one may hold the other.
import { formatQuantity } from '@dip-ledger/domain';
import type { StockOverlap } from '@dip-ledger/contracts';
import { formatLagos } from '../lib/time';

const quantity = (milli: string, unit: string) => `${formatQuantity(BigInt(milli))} ${unit}`;

export function OverlapWarning({
  overlaps,
  approving,
}: {
  overlaps: StockOverlap[];
  /** What the reader is about to approve. */
  approving: 'count' | 'receipt';
}) {
  if (overlaps.length === 0) return null;
  return (
    <div className="warn-box">
      <p className="sm">
        {approving === 'count'
          ? 'Goods of these items were waiting for approval when they were counted. They are not in stock; if they were counted, the count shows them as extra, and approving the receipt adds them again.'
          : 'These items were counted while these goods waited for approval. They are not in stock; if the count held them, approving this receipt adds them a second time.'}
      </p>
      <ul className="sm">
        {overlaps.map((overlap) => (
          <li key={`${overlap.receiptId}:${overlap.countId}:${overlap.productId}`}>
            {`${overlap.productName}: ${quantity(overlap.waitingMilli, overlap.unit)} waiting since ${formatLagos(overlap.receivedAt)}; ${quantity(overlap.countedMilli, overlap.unit)} counted ${formatLagos(overlap.countedAt)}.`}
          </li>
        ))}
      </ul>
    </div>
  );
}
