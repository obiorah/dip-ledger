import type { SaveRow } from '../wet-stock/delivery-saves';
import type { NewCountEntry } from './CountScreen';

/**
 * INV-06: the figure this phone writes, one row per item counted. It goes up through /sync/upload to the
 * same code as the back office's, with when it was typed here (BR-MRT-05). `counted_by` only shows the
 * counter their own figure until the server's row comes down; the server takes whoever was signed in.
 */
export function saveCountEntry(input: {
  save: SaveRow;
  entry: NewCountEntry;
  userId: string;
}): Promise<string> {
  const { entry } = input;
  return input.save('stock_count_entries', (at) => ({
    count_id: entry.countId,
    product_id: entry.productId,
    round: 1,
    counted_milli: entry.countedMilli.toString(),
    counted_at: at.toISOString(),
    unit_cost_kobo: entry.unitCostKobo === null ? null : entry.unitCostKobo.toString(),
    counted_by: input.userId,
  }));
}
