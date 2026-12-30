// INV-05, INV-06: the back office's stock counts: labels, the start form and the figures typed.
import { parseNaira, parseQuantity } from '@dip-ledger/domain';
import type {
  StockCountDetail,
  StockCountEntryInput,
  StockCountItemRow,
  StockCountStatus,
} from '@dip-ledger/contracts';

export const COUNT_STATUS_LABEL: Record<StockCountStatus, string> = {
  open: 'Counting',
  pending_approval: 'Waits for approval',
  posted: 'Posted',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
};

export const ITEM_STATE_LABEL: Record<StockCountItemRow['state'], string> = {
  not_counted: 'Not counted',
  second_count: 'Needs a second counter',
  recount: 'Count it again',
  ready: 'Counted',
};

export type CountScope = 'full' | 'category' | 'items';

export interface CountStartForm {
  scope: CountScope;
  opening: boolean;
  categoryId: string;
  productIds: string[];
  doubleCount: boolean;
  recountDifferences: boolean;
  note: string;
}

export const NO_COUNT: CountStartForm = {
  scope: 'full',
  opening: false,
  categoryId: '',
  productIds: [],
  doubleCount: false,
  recountDifferences: false,
  note: '',
};

export function countStartInputOf(stationId: string, form: CountStartForm) {
  if (form.scope === 'category' && !form.categoryId) throw new Error('Choose the category.');
  if (form.scope === 'items' && form.productIds.length === 0)
    throw new Error('Choose the items to count.');
  return {
    stationId,
    kind: form.scope === 'full' ? ('full' as const) : ('cycle' as const),
    // TODO(PRD-GAP): a station's first stock is a full count marked "Opening stock" (CTO default).
    opening: form.scope === 'full' && form.opening,
    categoryId: form.scope === 'category' ? form.categoryId : null,
    productIds: form.scope === 'items' ? form.productIds : [],
    doubleCount: form.doubleCount,
    recountDifferences: form.recountDifferences,
    note: form.note.trim() || null,
  };
}

/** What is typed against one item: the quantity and, on an opening count, the cost of one base unit. */
export interface Typed {
  quantity: string;
  cost: string;
}

/**
 * INV-06: the figures typed, as entries. An item that needs a recount is entered as round 2; an item
 * already settled is not entered again. The ids are made here so that sending twice adds once.
 */
export function countEntriesOf(
  count: Pick<StockCountDetail, 'opening' | 'items'>,
  typed: Readonly<Record<string, Typed>>,
  makeId: () => string,
): StockCountEntryInput[] {
  const entries: StockCountEntryInput[] = [];
  for (const item of count.items) {
    const each = typed[item.productId];
    const text = each?.quantity.trim() ?? '';
    if (!text) continue;
    const quantity = parseQuantity(text);
    if (quantity === null || quantity < 0n)
      throw new Error(`Enter how many ${item.productName} you counted, or leave it empty.`);
    let unitCostKobo: string | null = null;
    if (count.opening) {
      const costText = each?.cost.trim() ?? '';
      if (costText) {
        const cost = parseNaira(costText);
        if (cost === null || cost < 0n)
          throw new Error(`Enter the cost of one ${item.unit} of ${item.productName} in naira.`);
        unitCostKobo = cost.toString();
      }
    }
    entries.push({
      id: makeId(),
      productId: item.productId,
      round: item.state === 'recount' ? 2 : 1,
      countedMilli: quantity.toString(),
      unitCostKobo,
    });
  }
  if (entries.length === 0) throw new Error('Type a figure for at least one item.');
  return entries;
}

/** INV-05: the item a scanned or typed barcode names, among the count's items. */
export function itemByCode(items: readonly StockCountItemRow[], code: string) {
  const wanted = code.trim();
  return wanted ? (items.find((item) => item.barcodes.includes(wanted)) ?? null) : null;
}

/**
 * Whether an item takes a figure from this person now. Typing again replaces their own figure; a counter
 * who has counted an item waiting for a second counter waits for that person (blind, INV-06).
 */
export function takesFigure(item: StockCountItemRow) {
  return !(item.state === 'second_count' && item.mine.length > 0);
}

/**
 * INV-05 (CTO, 29 Dec): the items of a count that nobody counted. They keep their stock; the number is shown
 * before the count is finished, and the names once it is posted.
 */
export function notCountedItems(count: StockCountDetail | null): StockCountItemRow[] {
  return (count?.items ?? []).filter(
    (item) =>
      item.state === 'not_counted' &&
      item.counters === 0 &&
      item.mine.length === 0 &&
      item.countedMilli === null,
  );
}
