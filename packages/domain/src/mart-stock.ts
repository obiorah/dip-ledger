/**
 * Mart stock: the stock ledger's figures, worked out on read (INV-01, INV-03..INV-09, INV-13,
 * BR-MRT-01, BR-MRT-02, BR-MRT-05). Pure functions, no I/O. ADR 0021 explains the timing rules:
 * everything is placed by when it happened, never by when it reached the server.
 */
import { divideHalfUp, lineAmountKobo } from './money.js';
import { tradingDayBounds, tradingDayOf } from './trading-day.js';
import { stockValueKobo } from './wet-stock.js';

const THOUSANDTHS = 1000n;
const MILLIKOBO_PER_KOBO = 1000n;

// ---------------------------------------------------------------------------------------------------
// Entry types (INV-01)

/**
 * INV-01: every kind of stock-ledger entry. Stock on hand is the sum of entries; none is ever changed.
 * `reversal` takes back one earlier entry whole and counts at that entry's time. `transfer_back` puts a
 * transfer taken back by its sender back at the sender, when it was taken back (INV-10, CTO 1 Jan 2027).
 */
export const STOCK_ENTRY_TYPES = [
  'sale',
  'sale_void',
  'return',
  'receipt',
  'opening',
  'count',
  'count_correction',
  'write_off',
  'transfer_out',
  'transfer_in',
  'transfer_back',
  'reversal',
] as const;
export type StockEntryType = (typeof STOCK_ENTRY_TYPES)[number];

// ---------------------------------------------------------------------------------------------------
// Unit cost (BR-MRT-01, BR-MRT-02, ADR 0012)

/**
 * BR-MRT-01, BR-MRT-02: the cost of one base unit, in thousandths of a kobo, from a pack's cost in kobo.
 * The pack's cost is divided by its factor once, half-up: a carton of 24 at ₦5,000 is 20,833,333
 * millikobo (₦208.33333) a bottle.
 */
export function packUnitCostMillikobo(packCostKobo: bigint, factorMilli: bigint): bigint {
  if (factorMilli <= 0n) throw new RangeError('A unit factor must be above zero');
  return divideHalfUp(packCostKobo * MILLIKOBO_PER_KOBO * THOUSANDTHS, factorMilli);
}

// ---------------------------------------------------------------------------------------------------
// Replaying one item's ledger (INV-01, INV-10, INV-13, BR-MRT-01)

/**
 * One stock-ledger entry of one item, with what the cost needs from its source row.
 *
 * - `costMillikobo`: only on an entry that brings stock in at a known price (a receipt, an opening count
 *   line). `null` means the price is missing; leave it out for a movement that has no price of its own.
 * - `transferId`: on `transfer_out`, `transfer_in` and `transfer_back`. The receiving station takes the
 *   sender's average at the moment of sending; so does the sender when it takes the goods back.
 * - `reversesId`: on a `reversal`, the entry it takes back.
 */
export interface StockEvent {
  id: string;
  stationId: string;
  type: StockEntryType;
  at: Date;
  quantityMilli: bigint;
  costMillikobo?: bigint | null;
  transferId?: string;
  reversesId?: string;
}

/** One station's position in an item at a moment. `averageMillikobo` null is "Cost missing". */
export interface StockPosition {
  onHandMilli: bigint;
  averageMillikobo: bigint | null;
}

export interface StockReplay {
  /** Per station. A station with no entry is absent. */
  stations: Map<string, StockPosition>;
  /** INV-10: the sender's average when each transfer left, null when it had none. */
  transferCosts: Map<string, bigint | null>;
}

/** The moment an entry counts at: a reversal at its original's, a receipt of a transfer not before it left. */
function effectiveTimes(events: readonly StockEvent[]): Map<string, number> {
  const byId = new Map(events.map((event) => [event.id, event]));
  const sentAt = new Map<string, number>();
  for (const event of events)
    if (event.type === 'transfer_out' && event.transferId)
      sentAt.set(event.transferId, event.at.getTime());
  const times = new Map<string, number>();
  const own = (event: StockEvent): number => {
    const at = event.at.getTime();
    if (event.type === 'transfer_in' && event.transferId) {
      const sent = sentAt.get(event.transferId);
      return sent === undefined ? at : Math.max(at, sent);
    }
    return at;
  };
  for (const event of events) {
    const original = event.reversesId ? byId.get(event.reversesId) : undefined;
    times.set(event.id, own(original ?? event));
  }
  return times;
}

/**
 * The entries in the order they happened: by effective time, then a sending before its receipt, then
 * an original before its reversal, then by id so the order never depends on arrival.
 */
export function inStockOrder(events: readonly StockEvent[]): StockEvent[] {
  const times = effectiveTimes(events);
  const rank = (event: StockEvent) =>
    event.type === 'transfer_out' ? 0 : event.type === 'reversal' ? 2 : 1;
  return [...events].sort(
    (a, b) =>
      times.get(a.id)! - times.get(b.id)! ||
      rank(a) - rank(b) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/**
 * INV-01, INV-13, BR-MRT-01: replays one item's ledger, at every station of the tenant, up to `until`
 * (inclusive; all of it when left out). Stock on hand is the sum of entries. The average is weighted
 * per station and recalculated on each entry that brings stock in at a price:
 *
 *   new average = (stock × average + received × cost) ÷ (stock + received), half-up,
 *
 * and with stock at zero or below, or no average yet, it becomes the incoming cost. An entry with a
 * missing price adds stock and keeps the average. A reversed entry and its reversal are left out of the
 * average, as if neither happened, so a correction never moves the cost (ADR 0021).
 */
export function replayStock(events: readonly StockEvent[], until?: Date): StockReplay {
  const reversed = new Set<string>();
  const ids = new Set(events.map((event) => event.id));
  for (const event of events)
    if (event.type === 'reversal' && event.reversesId && ids.has(event.reversesId))
      reversed.add(event.reversesId);
  const times = effectiveTimes(events);
  const limit = until?.getTime();
  const stations = new Map<string, StockPosition>();
  const transferCosts = new Map<string, bigint | null>();
  for (const event of inStockOrder(events)) {
    if (limit !== undefined && times.get(event.id)! > limit) break;
    const position = stations.get(event.stationId) ?? { onHandMilli: 0n, averageMillikobo: null };
    stations.set(event.stationId, position);
    // A reversed entry and its reversal net to nothing at the same moment: neither happened.
    if (
      reversed.has(event.id) ||
      (event.type === 'reversal' &&
        event.reversesId !== undefined &&
        reversed.has(event.reversesId))
    )
      continue;
    if (event.type === 'transfer_out' && event.transferId)
      transferCosts.set(event.transferId, position.averageMillikobo);
    // INV-10: goods that arrive, or come back to a sender that took them back, enter at the cost they
    // left with.
    const cost =
      (event.type === 'transfer_in' || event.type === 'transfer_back') && event.transferId
        ? (transferCosts.get(event.transferId) ?? null)
        : event.costMillikobo;
    if (cost !== undefined && cost !== null && event.quantityMilli > 0n) {
      position.averageMillikobo =
        position.onHandMilli <= 0n || position.averageMillikobo === null
          ? cost
          : divideHalfUp(
              position.onHandMilli * position.averageMillikobo + event.quantityMilli * cost,
              position.onHandMilli + event.quantityMilli,
            );
    }
    position.onHandMilli += event.quantityMilli;
  }
  return { stations, transferCosts };
}

/** INV-01: one station's stock of the item at a moment (inclusive), by when things happened. */
export function stockAt(events: readonly StockEvent[], stationId: string, at: Date): bigint {
  return replayStock(events, at).stations.get(stationId)?.onHandMilli ?? 0n;
}

/** INV-13: one station's position in the item at a moment; "Cost missing" when never received at a price. */
export function positionAt(
  events: readonly StockEvent[],
  stationId: string,
  at?: Date,
): StockPosition {
  return (
    replayStock(events, at).stations.get(stationId) ?? { onHandMilli: 0n, averageMillikobo: null }
  );
}

/**
 * INV-13: the value of a position in kobo, half-up once; null when the cost is missing (never ₦0).
 * TODO(PRD-GAP): negative stock is valued at its average, so it lowers the total. Is that wanted?
 */
export function positionValueKobo(position: StockPosition): bigint | null {
  if (position.averageMillikobo === null) return position.onHandMilli === 0n ? 0n : null;
  return stockValueKobo(position.onHandMilli, position.averageMillikobo);
}

/** INV-13: one item of a valuation: its position at the moment and its value (null is "Cost missing"). */
export interface ValuedPosition extends StockPosition {
  valueKobo: bigint | null;
}

export interface StockValuation {
  /** Items with stock (above or below zero) at the moment, by item id. */
  items: Map<string, ValuedPosition>;
  /** The value of every item whose cost is known. */
  totalKobo: bigint;
  /** Items with stock whose cost is missing: never counted as ₦0 in the total. */
  costMissing: number;
}

/**
 * INV-13, ADR 0021: a station's stock valuation at a moment (inclusive): the replay of each item's ledger
 * cut there, quantity × average per item, half-up once, and their total. Items with no stock are left out.
 */
export function stockValuation(
  eventsByItem: ReadonlyMap<string, readonly StockEvent[]>,
  stationId: string,
  until?: Date,
): StockValuation {
  const items = new Map<string, ValuedPosition>();
  let totalKobo = 0n;
  let costMissing = 0;
  for (const [productId, events] of eventsByItem) {
    const position = positionAt(events, stationId, until);
    if (position.onHandMilli === 0n) continue;
    const valueKobo = positionValueKobo(position);
    if (valueKobo === null) costMissing += 1;
    else totalKobo += valueKobo;
    items.set(productId, { ...position, valueKobo });
  }
  return { items, totalKobo, costMissing };
}

/** INV-01: one entry of a station's ledger for an item, with the stock on hand after it. */
export interface StockMovement {
  event: StockEvent;
  /** When it counts: a reversal at its original's time, an arrival not before its sending. */
  countsAt: Date;
  onHandAfterMilli: bigint;
}

/**
 * INV-01: a station's entries of one item in the order they count, each with the running stock on hand.
 * The last balance is the stock on hand: the sum of entries. Other stations' entries are ignored.
 */
export function stockMovements(events: readonly StockEvent[], stationId: string): StockMovement[] {
  const times = effectiveTimes(events);
  let onHand = 0n;
  const movements: StockMovement[] = [];
  for (const event of inStockOrder(events)) {
    if (event.stationId !== stationId) continue;
    onHand += event.quantityMilli;
    movements.push({ event, countsAt: new Date(times.get(event.id)!), onHandAfterMilli: onHand });
  }
  return movements;
}

// ---------------------------------------------------------------------------------------------------
// Counts (INV-05, INV-06, BR-MRT-05)

/**
 * BR-MRT-05: a count line's difference: the counted quantity less what the ledger says for the moment
 * the line was counted. Sales during the count are therefore never part of the difference. The system
 * says 50, 3 are sold, then 46 are counted: the difference is −1, not −4.
 */
export function countDifferenceMilli(
  countedMilli: bigint,
  events: readonly StockEvent[],
  stationId: string,
  countedAt: Date,
): bigint {
  return countedMilli - stockAt(events, stationId, countedAt);
}

/** A count line already posted to the ledger. */
export interface PostedCountLine {
  id: string;
  stationId: string;
  countedAt: Date;
}

/** A further count correction: which line, the moment it counts at, and the quantity. */
export interface CountCorrection {
  countLineId: string;
  at: Date;
  quantityMilli: bigint;
}

/**
 * BR-MRT-05: an entry that reaches the ledger after a count was posted, but happened before one of its
 * lines was counted, would be taken off (or added) twice: the counter already saw its effect. This
 * returns the correction that puts stock at that moment back to what was counted, dated at the line's
 * time; the caller posts it in the same transaction as the entry. Only the earliest line at or after the
 * entry is corrected: from there on, stock is again what the counts say. Null when no line needs it.
 *
 * `lines` are the item's posted count lines at the entry's station, other than the entry's own.
 */
export function lateCountCorrection(
  lines: readonly PostedCountLine[],
  entry: Pick<StockEvent, 'stationId' | 'at' | 'quantityMilli'>,
): CountCorrection | null {
  if (entry.quantityMilli === 0n) return null;
  let earliest: PostedCountLine | null = null;
  for (const line of lines) {
    if (line.stationId !== entry.stationId) continue;
    if (line.countedAt.getTime() < entry.at.getTime()) continue;
    if (
      !earliest ||
      line.countedAt.getTime() < earliest.countedAt.getTime() ||
      (line.countedAt.getTime() === earliest.countedAt.getTime() && line.id < earliest.id)
    )
      earliest = line;
  }
  return earliest
    ? { countLineId: earliest.id, at: earliest.countedAt, quantityMilli: -entry.quantityMilli }
    : null;
}

/**
 * INV-06: two counters count blind. The items where their figures differ, or only one counted, go to a
 * recount. Each map is item id → counted base quantity.
 */
export function countersDisagree(
  first: ReadonlyMap<string, bigint>,
  second: ReadonlyMap<string, bigint>,
): string[] {
  const items = new Set([...first.keys(), ...second.keys()]);
  return [...items].filter((item) => first.get(item) !== second.get(item)).sort();
}

/** INV-06: one figure typed or scanned by one counter: round 1 is the count, round 2 a recount. */
export interface CountEntry {
  id: string;
  round: 1 | 2;
  countedBy: string;
  countedMilli: bigint;
  countedAt: Date;
  /** On an opening count: the cost of one base unit typed, in kobo, VAT included. */
  unitCostKobo?: bigint | null;
}

/**
 * Where one item of a count stands: `not_counted`; `second_count` (a double count still waits for a
 * second person); `recount` (the counters differ, or `recountDifferences` and it differs from the
 * ledger: someone counts it again, blind); `ready`.
 */
export type CountItemState = 'not_counted' | 'second_count' | 'recount' | 'ready';

export interface CountItemOutcome {
  state: CountItemState;
  /** The figure that stands when ready (with when it was counted), otherwise null. */
  entry: CountEntry | null;
  /** When ready: the figure less what the ledger says for the moment it was counted (BR-MRT-05). */
  differenceMilli: bigint | null;
}

const later = (a: CountEntry, b: CountEntry) =>
  a.countedAt.getTime() - b.countedAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * INV-06, BR-MRT-05: one item of a count, from its entries. A counter's latest entry in a round stands
 * over their earlier ones. A recount (round 2) settles the item: its latest entry stands. In a double
 * count, two people must have counted it, and their figures are compared by their differences from the
 * ledger at their own moments, so a sale between the two counts is no disagreement. The figure that
 * stands is the later of agreeing counts.
 */
export function countItemOutcome(
  entries: readonly CountEntry[],
  options: { doubleCount: boolean; recountDifferences: boolean },
  events: readonly StockEvent[],
  stationId: string,
): CountItemOutcome {
  const waiting = (state: CountItemState): CountItemOutcome => ({
    state,
    entry: null,
    differenceMilli: null,
  });
  const ready = (entry: CountEntry): CountItemOutcome => ({
    state: 'ready',
    entry,
    differenceMilli: countDifferenceMilli(entry.countedMilli, events, stationId, entry.countedAt),
  });
  const recounts = entries.filter((entry) => entry.round === 2).sort(later);
  if (recounts.length > 0) return ready(recounts[recounts.length - 1]!);
  const byCounter = new Map<string, CountEntry>();
  for (const entry of [...entries].sort(later)) byCounter.set(entry.countedBy, entry);
  const counted = [...byCounter.values()].sort(later);
  if (counted.length === 0) return waiting('not_counted');
  if (options.doubleCount) {
    if (counted.length < 2) return waiting('second_count');
    const differences = new Set(
      counted.map((entry) =>
        countDifferenceMilli(entry.countedMilli, events, stationId, entry.countedAt),
      ),
    );
    if (differences.size > 1) return waiting('recount');
  }
  const outcome = ready(counted[counted.length - 1]!);
  if (options.recountDifferences && outcome.differenceMilli !== 0n) return waiting('recount');
  return outcome;
}

/** INV-06, INV-07: the default adjustment limit per count or write-off, ₦20,000. */
export const DEFAULT_ADJUSTMENT_LIMIT_KOBO = 2_000_000n;

export interface ValuedLine {
  quantityMilli: bigint;
  averageMillikobo: bigint | null;
}

export interface AdjustmentValue {
  /** The sum of the lines' quantities without their signs, at average cost, in kobo (half-up once). */
  valueKobo: bigint;
  /** A non-zero line has no cost: its value is unknown. */
  costMissing: boolean;
}

/**
 * INV-06, INV-07: the value of a count's differences or a write-off: each line's quantity without its
 * sign, at its average cost. +₦15,000 and −₦15,000 is ₦30,000.
 */
export function adjustmentValue(lines: readonly ValuedLine[]): AdjustmentValue {
  let total = 0n;
  let costMissing = false;
  for (const line of lines) {
    if (line.quantityMilli === 0n) continue;
    if (line.averageMillikobo === null) {
      costMissing = true;
      continue;
    }
    const size = line.quantityMilli < 0n ? -line.quantityMilli : line.quantityMilli;
    total += size * line.averageMillikobo;
  }
  return { valueKobo: divideHalfUp(total, MILLIKOBO_PER_KOBO * THOUSANDTHS), costMissing };
}

/**
 * INV-06: a count needs approval by a holder of stock.adjustment.approve when its differences are worth
 * more than the station's limit. A difference on an item with no cost cannot be valued, so it always needs
 * approval; so does an opening count, whatever its value (CTO, 29 Dec: a low typed cost would otherwise
 * make any difference look worthless).
 */
export function countNeedsApproval(
  value: AdjustmentValue,
  limitKobo: bigint,
  opening = false,
): boolean {
  return opening || value.costMissing || value.valueKobo > limitKobo;
}

/**
 * INV-06, ROLE-03: a manager (stock.adjustment.approve "below_limit") may approve differences within the
 * limit only, and only when every one has a cost: with a cost missing, nobody can say it is within the
 * limit, so an owner or accountant decides (CTO, 29 Dec).
 */
export function withinApprovalLimit(value: AdjustmentValue, limitKobo: bigint): boolean {
  return !value.costMissing && value.valueKobo <= limitKobo;
}

// ---------------------------------------------------------------------------------------------------
// Write-offs (INV-07)

export const WRITE_OFF_REASONS = ['damaged', 'expired', 'internal_use', 'theft', 'other'] as const;
export type WriteOffReason = (typeof WRITE_OFF_REASONS)[number];

/**
 * INV-07: a write-off needs approval above the station's limit (₦20,000 by average cost by default).
 * TODO(PRD-GAP): theft, and an item whose cost is missing, always need approval.
 */
export function writeOffNeedsApproval(
  reason: WriteOffReason,
  value: AdjustmentValue,
  limitKobo: bigint,
): boolean {
  return reason === 'theft' || value.costMissing || value.valueKobo > limitKobo;
}

// ---------------------------------------------------------------------------------------------------
// Transfers between stations (INV-10)

/**
 * INV-10: a transfer is sent, then received (with or without differences), or taken back by its sender
 * while still on the way (CTO, 1 Jan 2027).
 */
export const STOCK_TRANSFER_STATUSES = [
  'sent',
  'received',
  'received_with_differences',
  'taken_back',
] as const;
export type StockTransferStatus = (typeof STOCK_TRANSFER_STATUSES)[number];

/** One line of a transfer: how much left the sender, and how much arrived once it has. */
export interface TransferLineOutcome {
  productId: string;
  sentMilli: bigint;
  receivedMilli: bigint;
}

/** INV-10: what arrived less what was sent, for each line where they differ (negative is short). */
export function transferDifferences(
  lines: readonly TransferLineOutcome[],
): { productId: string; differenceMilli: bigint }[] {
  return lines
    .map((line) => ({
      productId: line.productId,
      differenceMilli: line.receivedMilli - line.sentMilli,
    }))
    .filter((line) => line.differenceMilli !== 0n);
}

/** INV-10: received, or received with differences when any line arrived other than it left. */
export function transferArrivalStatus(
  lines: readonly TransferLineOutcome[],
): 'received' | 'received_with_differences' {
  return transferDifferences(lines).length > 0 ? 'received_with_differences' : 'received';
}

// ---------------------------------------------------------------------------------------------------
// Receiving against an order (INV-03, INV-04)

/** INV-04: a receipt more than this share above its order line, quantity or cost, needs approval. */
export const RECEIPT_TOLERANCE_PERCENT = 10n;

export interface OrderLineTerms {
  /** Ordered quantity, in thousandths of the order's unit. */
  quantityMilli: bigint;
  factorMilli: bigint;
  /** Cost of one order unit, kobo. */
  unitCostKobo: bigint;
}

export interface ReceiptLineTerms {
  quantityMilli: bigint;
  factorMilli: bigint;
  unitCostKobo: bigint;
}

export interface ReceiptCheck {
  quantityOver: boolean;
  costOver: boolean;
  needsApproval: boolean;
}

/**
 * INV-04: a receipt line against an order line. The quantity is checked with everything received on the
 * line so far (`receivedBaseMilli`, in base thousandths, approved or waiting), so two part deliveries
 * cannot slip past it; the cost per base unit against the order's. Exactly 10% above needs no approval.
 * Worked out by cross-multiplying, so nothing is rounded.
 */
export function receiptCheck(
  order: OrderLineTerms,
  receivedBaseMilli: bigint,
  receipt: ReceiptLineTerms,
): ReceiptCheck {
  const hundred = 100n;
  const allowed = hundred + RECEIPT_TOLERANCE_PERCENT;
  // Base thousandths × 1000, so a pack's quantity needs no rounding.
  const receivedScaled =
    receivedBaseMilli * THOUSANDTHS + receipt.quantityMilli * receipt.factorMilli;
  const orderedScaled = order.quantityMilli * order.factorMilli;
  const quantityOver = receivedScaled * hundred > orderedScaled * allowed;
  // c ÷ f_r > C ÷ f_o × 110% ⇔ c × f_o × 100 > C × f_r × 110.
  const costOver =
    receipt.unitCostKobo * order.factorMilli * hundred >
    order.unitCostKobo * receipt.factorMilli * allowed;
  return { quantityOver, costOver, needsApproval: quantityOver || costOver };
}

// ---------------------------------------------------------------------------------------------------
// Batches (INV-09)

/** A batch brought in with a receipt (or a transfer), for an item that tracks expiry. */
export interface StockBatch {
  key: string;
  /** Trading-day date, YYYY-MM-DD. */
  expiresOn: string;
}

/** An entry of one station and item, for batches: in with a batch, or any other movement. */
export interface BatchEvent {
  id: string;
  at: Date;
  quantityMilli: bigint;
  batch?: StockBatch;
}

export interface BatchBalance {
  key: string;
  expiresOn: string;
  remainingMilli: bigint;
}

export interface BatchReplay {
  batches: BatchBalance[];
  /** Stock that came in without a batch (a return, a count found more), less what was sold from it. */
  unbatchedMilli: bigint;
  /** INV-10: which batches each outgoing entry took, by entry id. */
  taken: Map<string, { key: string; quantityMilli: bigint }[]>;
}

/**
 * INV-09: batches worked out on read, first-expiry-first-out. Every outgoing entry takes from the batch
 * that expires first and still holds stock, then the next; stock that came in without a batch goes
 * last. Nothing is ever blocked: what cannot be taken from a batch makes the unbatched stock negative.
 * Positive entries without a batch (returns, counts that found more) are unbatched. A negative entry
 * that brings a batch back (a reversed receipt) takes from that batch.
 */
export function replayBatches(events: readonly BatchEvent[]): BatchReplay {
  const ordered = [...events].sort(
    (a, b) => a.at.getTime() - b.at.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const balances = new Map<string, BatchBalance>();
  const taken = new Map<string, { key: string; quantityMilli: bigint }[]>();
  let unbatched = 0n;
  for (const event of ordered) {
    if (event.quantityMilli >= 0n) {
      if (!event.batch) {
        unbatched += event.quantityMilli;
        continue;
      }
      const balance = balances.get(event.batch.key) ?? {
        key: event.batch.key,
        expiresOn: event.batch.expiresOn,
        remainingMilli: 0n,
      };
      balance.remainingMilli += event.quantityMilli;
      balances.set(event.batch.key, balance);
      continue;
    }
    let left = -event.quantityMilli;
    const took: { key: string; quantityMilli: bigint }[] = [];
    const named = event.batch ? balances.get(event.batch.key) : undefined;
    const order = named
      ? [named]
      : [...balances.values()]
          .filter((balance) => balance.remainingMilli > 0n)
          .sort((a, b) =>
            a.expiresOn < b.expiresOn ? -1 : a.expiresOn > b.expiresOn ? 1 : a.key < b.key ? -1 : 1,
          );
    for (const balance of order) {
      if (left === 0n) break;
      const part = named ? left : balance.remainingMilli < left ? balance.remainingMilli : left;
      if (part <= 0n) continue;
      balance.remainingMilli -= part;
      left -= part;
      took.push({ key: balance.key, quantityMilli: part });
    }
    unbatched -= left;
    taken.set(event.id, took);
  }
  return {
    batches: [...balances.values()].sort((a, b) =>
      a.expiresOn < b.expiresOn ? -1 : a.expiresOn > b.expiresOn ? 1 : a.key < b.key ? -1 : 1,
    ),
    unbatchedMilli: unbatched,
    taken,
  };
}

/** INV-09: the default near-expiry window, a tenant setting. */
export const DEFAULT_NEAR_EXPIRY_DAYS = 30;

/** The trading day `days` after `day` (YYYY-MM-DD). */
export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

/** INV-09: the batches still holding stock that expire within the window (already expired included). */
export function nearExpiry(
  batches: readonly BatchBalance[],
  today: string,
  days: number = DEFAULT_NEAR_EXPIRY_DAYS,
): BatchBalance[] {
  const last = addDays(today, days);
  return batches.filter((batch) => batch.remainingMilli > 0n && batch.expiresOn <= last);
}

// ---------------------------------------------------------------------------------------------------
// Low stock and reorder (INV-08)

/** INV-08: the low-stock alert fires when stock on hand falls to or below the reorder level. */
export function isLowStock(onHandMilli: bigint, reorderLevelMilli: bigint): boolean {
  return onHandMilli <= reorderLevelMilli;
}

/**
 * INV-08: what to order to reach the target level, in whole packs of the order unit (rounded up).
 * TODO(PRD-GAP): the target is a field per item and station; until it is set, twice the reorder level.
 * Zero when stock is above the reorder level or already at the target.
 */
export function reorderPacks(input: {
  onHandMilli: bigint;
  reorderLevelMilli: bigint;
  targetLevelMilli: bigint | null;
  packFactorMilli: bigint;
}): bigint {
  if (input.packFactorMilli <= 0n) throw new RangeError('A unit factor must be above zero');
  if (!isLowStock(input.onHandMilli, input.reorderLevelMilli)) return 0n;
  const target = input.targetLevelMilli ?? input.reorderLevelMilli * 2n;
  const need = target - input.onHandMilli;
  if (need <= 0n) return 0n;
  // A pack's factor is also its size in base thousandths: a pack of 12 is 12,000.
  return (need + input.packFactorMilli - 1n) / input.packFactorMilli;
}

/**
 * INV-08, INV-09: the digests go out this long after the trading day starts.
 * TODO(PRD-GAP): the PRD names no time. Default (CTO, 28 Dec): low stock daily, 30 minutes after the day
 * starts; near expiry on Mondays at the same time; nothing is sent when there is nothing to say.
 */
export const STOCK_DIGEST_AFTER_START_MS = 30 * 60_000;

/** INV-08, INV-09: when the trading day's digests are due. */
export function stockDigestAt(tradingDay: string, dayStart: string): Date {
  return new Date(
    tradingDayBounds(tradingDay, dayStart).from.getTime() + STOCK_DIGEST_AFTER_START_MS,
  );
}

/** A trading day (YYYY-MM-DD) that falls on a Monday. */
export function isMonday(tradingDay: string): boolean {
  return new Date(`${tradingDay}T00:00:00.000Z`).getUTCDay() === 1;
}

/**
 * INV-08, INV-09: the digests due at `now`: none before today's digest time; after it, low stock every day
 * and near expiry on Mondays. Each is sent once a day by its dedupe key, so asking again changes nothing.
 */
export function dueStockDigests(
  now: Date,
  dayStart: string,
): { tradingDay: string; lowStock: boolean; nearExpiry: boolean } {
  const tradingDay = tradingDayOf(now, dayStart);
  const due = stockDigestAt(tradingDay, dayStart).getTime() <= now.getTime();
  return { tradingDay, lowStock: due, nearExpiry: due && isMonday(tradingDay) };
}

/** INV-08, INV-09: the first digest time after `now`: today's, or the next trading day's. */
export function nextStockDigest(now: Date, dayStart: string): Date {
  const tradingDay = tradingDayOf(now, dayStart);
  const today = stockDigestAt(tradingDay, dayStart);
  if (today.getTime() > now.getTime()) return today;
  const { to } = tradingDayBounds(tradingDay, dayStart);
  return stockDigestAt(tradingDayOf(to, dayStart), dayStart);
}

/** INV-02: an order's number as people say it: order 1 is PO-00001. */
export function purchaseOrderNumber(orderNo: number): string {
  return `PO-${String(orderNo).padStart(5, '0')}`;
}

/** INV-02: an order line's cost, quantity (thousandths of its unit) × the cost of one unit, rounded once. */
export function orderLineTotalKobo(quantityMilli: bigint, unitCostKobo: bigint): bigint {
  return lineAmountKobo(quantityMilli, unitCostKobo);
}

/** INV-02: the order's total is the sum of its rounded lines, so it matches the lines printed. */
export function orderTotalKobo(
  lines: readonly { quantityMilli: bigint; unitCostKobo: bigint }[],
): bigint {
  return lines.reduce(
    (sum, line) => sum + orderLineTotalKobo(line.quantityMilli, line.unitCostKobo),
    0n,
  );
}

/** One order line, for its order's status: what was ordered and what has been taken into stock, base units. */
export interface OrderLineProgress {
  /** Ordered, in thousandths of the base unit (quantity × factor). */
  orderedBaseMilli: bigint;
  /** Posted receipts against the line, in thousandths of the base unit. Waiting ones are not counted. */
  receivedBaseMilli: bigint;
}

/**
 * INV-02, INV-03: a sent order's status after its receipts: received when every line has had at least what
 * was ordered, partly received when anything has come in, otherwise still sent. A receipt waiting for
 * approval (INV-04) has not entered stock, so it moves nothing.
 */
export function orderStatusAfterReceipts(
  lines: readonly OrderLineProgress[],
): 'sent' | 'partly_received' | 'received' {
  if (lines.length > 0 && lines.every((line) => line.receivedBaseMilli >= line.orderedBaseMilli))
    return 'received';
  return lines.some((line) => line.receivedBaseMilli > 0n) ? 'partly_received' : 'sent';
}

/** INV-03: one receipt line's cost, quantity (thousandths of its unit) × the cost of one unit, rounded once. */
export function receiptLineTotalKobo(quantityMilli: bigint, unitCostKobo: bigint): bigint {
  return lineAmountKobo(quantityMilli, unitCostKobo);
}

// ---------------------------------------------------------------------------------------------------
// INV-12: supplier invoices, payments and ageing.

const DAY_MS = 86_400_000;
const isoDay = /^\d{4}-\d{2}-\d{2}$/;

function dayNumber(day: string): number {
  if (!isoDay.test(day)) throw new Error(`Not a date: ${day}`);
  return Date.parse(`${day}T00:00:00Z`) / DAY_MS;
}

/** INV-12: an invoice is due on its date plus the supplier's payment terms; 0 days is due on its date. */
export function invoiceDueOn(invoiceDate: string, paymentTermsDays: number): string {
  return addDays(invoiceDate, paymentTermsDays);
}

/** INV-12: what an invoice covers, a receipt's value as received: the sum of its rounded lines (INV-02). */
export function receiptValueKobo(
  lines: readonly { quantityMilli: bigint; unitCostKobo: bigint }[],
): bigint {
  return orderTotalKobo(lines);
}

export const AGEING_BUCKETS = [
  'not_due',
  'days_1_30',
  'days_31_60',
  'days_61_90',
  'over_90',
] as const;
export type AgeingBucket = (typeof AGEING_BUCKETS)[number];

/** INV-12: days past the due date on `today` (Lagos trading day); 0 or less is not yet due. */
export function daysOverdue(dueOn: string, today: string): number {
  return dayNumber(today) - dayNumber(dueOn);
}

/**
 * INV-12: where an amount still owed falls, by days past its due date. TODO(PRD-GAP): the ageing bands.
 * CTO default (28 Dec 2026): not due, 1–30, 31–60, 61–90 and over 90 days.
 */
export function ageingBucket(dueOn: string, today: string): AgeingBucket {
  const days = daysOverdue(dueOn, today);
  if (days <= 0) return 'not_due';
  if (days <= 30) return 'days_1_30';
  if (days <= 60) return 'days_31_60';
  if (days <= 90) return 'days_61_90';
  return 'over_90';
}

/** INV-12: what is still owed, split by ageing band. Settled invoices (nothing owed) add nothing. */
export function supplierAgeing(
  invoices: readonly { dueOn: string; outstandingKobo: bigint }[],
  today: string,
): Record<AgeingBucket, bigint> {
  const totals = Object.fromEntries(AGEING_BUCKETS.map((bucket) => [bucket, 0n])) as Record<
    AgeingBucket,
    bigint
  >;
  for (const invoice of invoices)
    if (invoice.outstandingKobo > 0n)
      totals[ageingBucket(invoice.dueOn, today)] += invoice.outstandingKobo;
  return totals;
}

/**
 * INV-10 (CTO, 1 Jan): an arrival the form asks about once before it is recorded: more than was sent, or
 * nothing at all of something that was sent. It is never refused or held.
 * TODO(PRD-GAP): should an arrival of more than was sent need a manager's approval?
 */
export function arrivalNeedsAsking(sentMilli: bigint, receivedMilli: bigint): boolean {
  return receivedMilli > sentMilli || (receivedMilli === 0n && sentMilli > 0n);
}

/** INV-10, INV-13: goods of one item sent from a station and not yet arrived at a moment. */
export interface OnTheWayPosition {
  quantityMilli: bigint;
  /** At the cost the goods left with; null when any of them left with no cost ("Cost missing"). */
  valueKobo: bigint | null;
}

export interface OnTheWayFrom {
  items: Map<string, OnTheWayPosition>;
  /** The value of the items whose cost is known; outside the station's valuation total. */
  totalKobo: bigint;
  costMissing: number;
}

/**
 * INV-10, INV-13 (CTO, 1 Jan): goods on the way from a station at a moment (inclusive): sent by then and
 * not arrived by then, at the sender's average when they left (the cost they arrive with). They are in
 * neither station's valuation, so this is a separate line, never added to the total. A sending taken back
 * by then is not on the way. `arrivals` is when each transfer arrived; it counts no earlier than it left.
 */
export function onTheWayFrom(
  eventsByItem: ReadonlyMap<string, readonly StockEvent[]>,
  stationId: string,
  arrivals: ReadonlyMap<string, Date>,
  until?: Date,
): OnTheWayFrom {
  const limit = until?.getTime() ?? Number.POSITIVE_INFINITY;
  const items = new Map<string, OnTheWayPosition>();
  let totalKobo = 0n;
  let costMissing = 0;
  for (const [productId, events] of eventsByItem) {
    // INV-10: a transfer taken back is back at the sender from then on.
    const takenBackAt = new Map<string, number>();
    for (const event of events)
      if (event.type === 'transfer_back' && event.transferId)
        takenBackAt.set(event.transferId, event.at.getTime());
    let costs: Map<string, bigint | null> | null = null;
    let quantityMilli = 0n;
    let valueKobo: bigint | null = 0n;
    for (const event of events) {
      if (event.type !== 'transfer_out' || event.stationId !== stationId || !event.transferId)
        continue;
      const sent = event.at.getTime();
      if (sent > limit) continue;
      const takenBack = takenBackAt.get(event.transferId);
      if (takenBack !== undefined && takenBack <= limit) continue;
      const arrived = arrivals.get(event.transferId);
      if (arrived && Math.max(arrived.getTime(), sent) <= limit) continue;
      costs ??= replayStock(events, until).transferCosts;
      const quantity = -event.quantityMilli;
      const cost = costs.get(event.transferId) ?? null;
      quantityMilli += quantity;
      valueKobo =
        valueKobo === null || cost === null ? null : valueKobo + stockValueKobo(quantity, cost);
    }
    if (quantityMilli === 0n) continue;
    if (valueKobo === null) costMissing += 1;
    else totalKobo += valueKobo;
    items.set(productId, { quantityMilli, valueKobo });
  }
  return { items, totalKobo, costMissing };
}
