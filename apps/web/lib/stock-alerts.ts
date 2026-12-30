// INV-08, INV-09: the words and the input check behind the reorder tab.
import { formatQuantity } from '@dip-ledger/domain';
import type { ReorderRow } from '@dip-ledger/contracts';

/** INV-08: the suggestion in words, e.g. "2 × Pack of 12 (24 bottle)", or "10 loaf" in the base unit. */
export function reorderText(row: ReorderRow): string {
  const base = `${formatQuantity(BigInt(row.suggestedBaseMilli))} ${row.unit}`;
  if (row.packFactorMilli === '1000') return base;
  return `${row.suggestedPacks} × ${row.packName} (${base})`;
}

/** INV-09: the window an owner types, in whole days from 1 to 365. */
export function nearExpiryDaysOf(text: string): number {
  const trimmed = text.trim();
  const days = /^\d{1,3}$/.test(trimmed) ? Number(trimmed) : NaN;
  if (!Number.isInteger(days) || days < 1 || days > 365)
    throw new Error('Enter the window in whole days, from 1 to 365.');
  return days;
}
