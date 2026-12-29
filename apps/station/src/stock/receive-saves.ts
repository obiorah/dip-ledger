import { baseQuantityMilli, receiptCheck } from '@dip-ledger/domain';
import type { SaveRow } from '../wet-stock/delivery-saves';
import type { OrderLineState, UploadedLine } from './stock-store';

/** INV-03: one line of goods as received on the phone. */
export interface NewReceiptLine {
  /** The order line it is received against; null for an item that was not on the order. */
  orderLineId: string | null;
  productId: string;
  /** A pack of the item, or null for its base unit. */
  unitId: string | null;
  factorMilli: bigint;
  /** Thousandths of the unit received. */
  quantityMilli: bigint;
  /** What one of the unit cost, kobo, with VAT. */
  unitCostKobo: bigint;
  batchNo: string | null;
  expiresOn: string | null;
}

export interface NewReceipt {
  supplierId: string;
  orderId: string | null;
  supplierInvoiceNo: string | null;
  note: string | null;
  lines: NewReceiptLine[];
}

/**
 * INV-04: whether this receipt will wait for approval, on the phone's figures: a line above its order line by
 * more than 10% (with everything received on it so far) or costing more than 10% above the order's price.
 * The server checks it again when the receipt arrives.
 */
export function receiptWaits(receipt: NewReceipt, orderLines: readonly OrderLineState[]): boolean {
  return linesWaiting(receipt.lines, orderLines).some(Boolean);
}

/**
 * INV-04, INV-09 (CTO, 29 Dec): which lines take their order line above 10%. An order line may come in parts
 * with their own expiry dates; each part is checked with what came before it, the earlier parts included.
 */
export function linesWaiting(
  lines: readonly (NewReceiptLine | null)[],
  orderLines: readonly OrderLineState[],
): boolean[] {
  const partsSoFar = new Map<string, bigint>();
  return lines.map((line) => {
    if (!line) return false;
    const orderLine = orderLines.find((each) => each.id === line.orderLineId);
    if (!orderLine) return false;
    const earlier = partsSoFar.get(orderLine.id) ?? 0n;
    partsSoFar.set(orderLine.id, earlier + baseQuantityMilli(line.quantityMilli, line.factorMilli));
    return receiptCheck(orderLine, orderLine.receivedBaseMilli + earlier, line).needsApproval;
  });
}

/** What is left to receive on an order line, in its own unit's thousandths; never below zero. */
export function leftToReceiveMilli(line: OrderLineState): bigint {
  const orderedBase = baseQuantityMilli(line.quantityMilli, line.factorMilli);
  const left = orderedBase - line.receivedBaseMilli;
  if (left <= 0n || line.factorMilli <= 0n) return 0n;
  // Back to the line's unit, rounded down: a part pack is not offered.
  return (left * 1000n) / line.factorMilli;
}

/**
 * INV-03: the receipt row this phone writes. Its lines go up with it as JSON; the server takes the goods into
 * stock (or holds them for approval, INV-04) when the row arrives, at the time it was made here (DEV-03).
 */
export function saveReceipt(input: {
  save: SaveRow;
  receipt: NewReceipt;
  orderLines: readonly OrderLineState[];
}): Promise<string> {
  const { receipt } = input;
  const lines: UploadedLine[] = receipt.lines.map((line) => ({
    orderLineId: line.orderLineId,
    productId: line.productId,
    unitId: line.unitId,
    quantityMilli: line.quantityMilli.toString(),
    unitCostKobo: line.unitCostKobo.toString(),
    batchNo: line.batchNo,
    expiresOn: line.expiresOn,
  }));
  return input.save('goods_receipts', (at) => ({
    supplier_id: receipt.supplierId,
    order_id: receipt.orderId,
    supplier_invoice_no: receipt.supplierInvoiceNo,
    note: receipt.note,
    lines: JSON.stringify(lines),
    // Shown until the server's row comes down.
    status: receiptWaits(receipt, input.orderLines) ? 'pending_approval' : 'posted',
    received_at: at.toISOString(),
  }));
}
