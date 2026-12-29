// INV-02, INV-11: what the Shop stock page turns its forms into. Amounts are typed in naira and kept in
// kobo; quantities are typed as numbers and kept in thousandths (BR-NUM).
import { baseQuantityMilli, parseNaira, parseQuantity, receiptCheck } from '@dip-ledger/domain';
import type {
  GoodsReceiptInput,
  GoodsReceiptStatus,
  PurchaseOrderInput,
  PurchaseOrderRow,
  StockItemOption,
  PurchaseOrderStatus,
  SupplierInput,
  SupplierRow,
} from '@dip-ledger/contracts';

export const ORDER_STATUS_LABEL: Record<PurchaseOrderStatus, string> = {
  draft: 'Draft',
  sent: 'Sent',
  partly_received: 'Partly received',
  received: 'Received',
  cancelled: 'Cancelled',
};

export interface OrderLineForm {
  productId: string;
  /** '' is the item's base unit. */
  unitId: string;
  quantity: string;
  unitCost: string;
}

export interface OrderForm {
  supplierId: string;
  expectedOn: string;
  note: string;
  lines: OrderLineForm[];
}

export const NO_LINE: OrderLineForm = { productId: '', unitId: '', quantity: '', unitCost: '' };
export const NO_ORDER: OrderForm = { supplierId: '', expectedOn: '', note: '', lines: [NO_LINE] };

/** INV-02: the order form as the API takes it. Throws a sentence to show when something is missing. */
export function orderInputOf(stationId: string, form: OrderForm): PurchaseOrderInput {
  if (!form.supplierId) throw new Error('Choose the supplier.');
  const lines = form.lines.filter(
    (line) => line.productId || line.quantity.trim() || line.unitCost.trim(),
  );
  if (lines.length === 0) throw new Error('Add at least one item.');
  return {
    stationId,
    supplierId: form.supplierId,
    expectedOn: form.expectedOn || null,
    note: form.note.trim() || null,
    lines: lines.map((line, index) => {
      const n = index + 1;
      if (!line.productId) throw new Error(`Choose the item on line ${n}.`);
      const quantity = parseQuantity(line.quantity.trim());
      if (quantity === null || quantity <= 0n) throw new Error(`Enter how many on line ${n}.`);
      const cost = parseNaira(line.unitCost.trim());
      if (cost === null || cost < 0n) throw new Error(`Enter the unit cost in naira on line ${n}.`);
      return {
        productId: line.productId,
        unitId: line.unitId || null,
        quantityMilli: quantity.toString(),
        unitCostKobo: cost.toString(),
      };
    }),
  };
}

export interface SupplierForm {
  name: string;
  contactName: string;
  phone: string;
  email: string;
  address: string;
  paymentTermsDays: string;
  bankName: string;
  bankAccountNumber: string;
  bankAccountName: string;
}

export const NO_SUPPLIER: SupplierForm = {
  name: '',
  contactName: '',
  phone: '',
  email: '',
  address: '',
  paymentTermsDays: '30',
  bankName: '',
  bankAccountNumber: '',
  bankAccountName: '',
};

export function supplierFormOf(row: SupplierRow): SupplierForm {
  return {
    name: row.name,
    contactName: row.contactName ?? '',
    phone: row.phone ?? '',
    email: row.email ?? '',
    address: row.address ?? '',
    paymentTermsDays: row.paymentTermsDays === null ? '30' : String(row.paymentTermsDays),
    bankName: row.bankName ?? '',
    bankAccountNumber: row.bankAccountNumber ?? '',
    bankAccountName: row.bankAccountName ?? '',
  };
}

/** INV-11: the supplier form as the API takes it. */
export function supplierInputOf(form: SupplierForm): SupplierInput {
  if (!form.name.trim()) throw new Error('Give the supplier a name.');
  const terms = form.paymentTermsDays.trim();
  if (!/^\d{1,3}$/.test(terms) || Number(terms) > 365)
    throw new Error('Enter the payment terms as days, from 0 to 365.');
  const account = form.bankAccountNumber.trim();
  if (account && !/^\d{10}$/.test(account))
    throw new Error('A NUBAN account number has 10 digits.');
  return {
    name: form.name.trim(),
    contactName: form.contactName.trim() || null,
    phone: form.phone.trim() || null,
    email: form.email.trim() || null,
    address: form.address.trim() || null,
    paymentTermsDays: Number(terms),
    bankName: form.bankName.trim() || null,
    bankAccountNumber: account || null,
    bankAccountName: form.bankAccountName.trim() || null,
  };
}

// ---------------------------------------------------------------------------------------------------
// INV-03, INV-04: goods received

export const RECEIPT_STATUS_LABEL: Record<GoodsReceiptStatus, string> = {
  posted: 'In stock',
  pending_approval: 'Waits for approval',
  rejected: 'Rejected',
  reversed: 'Reversed',
};

export interface ReceiptLineForm {
  /** '' for an item that was not on the order. */
  orderLineId: string;
  productId: string;
  /** '' is the item's base unit. */
  unitId: string;
  quantity: string;
  unitCost: string;
  batchNo: string;
  expiresOn: string;
}

export interface ReceiptForm {
  /** '' for goods that came without an order. */
  orderId: string;
  supplierId: string;
  supplierInvoiceNo: string;
  note: string;
  lines: ReceiptLineForm[];
}

export const NO_RECEIPT_LINE: ReceiptLineForm = {
  orderLineId: '',
  productId: '',
  unitId: '',
  quantity: '',
  unitCost: '',
  batchNo: '',
  expiresOn: '',
};
export const NO_RECEIPT: ReceiptForm = {
  orderId: '',
  supplierId: '',
  supplierInvoiceNo: '',
  note: '',
  lines: [NO_RECEIPT_LINE],
};

/**
 * INV-04, INV-09 (CTO, 29 Dec): one delivery may bring an item with two expiry dates. Adds a line after
 * `index` for the same item (and order line, unit and cost), with its own quantity, batch and expiry.
 */
export function withAnotherExpiry(form: ReceiptForm, index: number): ReceiptForm {
  const line = form.lines[index];
  if (!line) return form;
  const part: ReceiptLineForm = { ...line, quantity: '', batchNo: '', expiresOn: '' };
  return {
    ...form,
    lines: [...form.lines.slice(0, index + 1), part, ...form.lines.slice(index + 1)],
  };
}

/** Whether the line is a further part of an order line that an earlier line already names. */
export function isFurtherPart(form: ReceiptForm, index: number): boolean {
  const orderLineId = form.lines[index]?.orderLineId;
  return (
    !!orderLineId && form.lines.slice(0, index).some((line) => line.orderLineId === orderLineId)
  );
}

/** What is left to receive on an order line, in thousandths of its unit: in stock and waiting both count. */
export function leftOnLineMilli(line: PurchaseOrderRow['lines'][number]): bigint {
  const factor = BigInt(line.factorMilli);
  const left =
    baseQuantityMilli(BigInt(line.quantityMilli), factor) -
    BigInt(line.receivedBaseMilli) -
    BigInt(line.waitingBaseMilli);
  return left > 0n && factor > 0n ? (left * 1000n) / factor : 0n;
}

/** INV-03: the form for an order, each line at what is left and the order's price. */
export function receiptFormOf(order: PurchaseOrderRow): ReceiptForm {
  return {
    orderId: order.id,
    supplierId: order.supplierId,
    supplierInvoiceNo: '',
    note: '',
    lines: order.lines.map((line) => {
      const left = leftOnLineMilli(line);
      return {
        orderLineId: line.id,
        productId: line.productId,
        unitId: line.unitId ?? '',
        quantity: left > 0n ? thousandthsText(left) : '',
        unitCost: koboText(BigInt(line.unitCostKobo)),
        batchNo: '',
        expiresOn: '',
      };
    }),
  };
}

const thousandthsText = (milli: bigint) => {
  const whole = milli / 1000n;
  const part = (milli % 1000n).toString().padStart(3, '0').replace(/0+$/, '');
  return part ? `${whole}.${part}` : whole.toString();
};
const koboText = (kobo: bigint) => `${kobo / 100n}.${(kobo % 100n).toString().padStart(2, '0')}`;

/** The factor of the line's unit: the pack's, or 1 for the base unit. */
function factorOf(line: ReceiptLineForm, items: readonly StockItemOption[]): bigint {
  const pack = items
    .find((item) => item.id === line.productId)
    ?.packs.find((each) => each.id === line.unitId);
  return pack ? BigInt(pack.factorMilli) : 1000n;
}

/**
 * INV-04: the lines that will wait for approval, on the page's figures: more than 10% above the order line
 * with everything received on it so far, or a cost more than 10% above its price. The server checks again.
 */
export function linesOver(
  form: ReceiptForm,
  order: PurchaseOrderRow | null,
  items: readonly StockItemOption[],
): Set<number> {
  const over = new Set<number>();
  if (!order) return over;
  // INV-04 (CTO, 29 Dec): an order line in parts (two expiry dates) is checked on their sum, as the server does.
  const partsSoFar = new Map<string, bigint>();
  form.lines.forEach((line, index) => {
    const orderLine = order.lines.find((each) => each.id === line.orderLineId);
    const quantity = parseQuantity(line.quantity.trim());
    const cost = parseNaira(line.unitCost.trim());
    if (!orderLine || quantity === null || quantity === 0n || cost === null) return;
    const factorMilli = factorOf(line, items);
    const earlier = partsSoFar.get(orderLine.id) ?? 0n;
    const check = receiptCheck(
      {
        quantityMilli: BigInt(orderLine.quantityMilli),
        factorMilli: BigInt(orderLine.factorMilli),
        unitCostKobo: BigInt(orderLine.unitCostKobo),
      },
      BigInt(orderLine.receivedBaseMilli) + BigInt(orderLine.waitingBaseMilli) + earlier,
      { quantityMilli: quantity, factorMilli, unitCostKobo: cost },
    );
    partsSoFar.set(orderLine.id, earlier + baseQuantityMilli(quantity, factorMilli));
    if (check.needsApproval) over.add(index);
  });
  return over;
}

/**
 * INV-03: the receipt form as the API takes it. Lines left empty are not received. Throws a sentence to show
 * when something is missing.
 */
export function receiptInputOf(
  stationId: string,
  form: ReceiptForm,
  items: readonly StockItemOption[],
): GoodsReceiptInput {
  if (!form.supplierId) throw new Error('Choose the supplier.');
  const lines = form.lines.flatMap((line, index) => {
    const n = index + 1;
    const typed = line.quantity.trim();
    if (!typed && (line.orderLineId || !line.productId)) return [];
    if (!line.productId) throw new Error(`Choose the item on line ${n}.`);
    const quantity = parseQuantity(typed);
    if (quantity === null || quantity < 0n) throw new Error(`Enter how many came on line ${n}.`);
    if (quantity === 0n) return [];
    const cost = parseNaira(line.unitCost.trim());
    if (cost === null || cost < 0n) throw new Error(`Enter the unit cost in naira on line ${n}.`);
    const item = items.find((each) => each.id === line.productId);
    const tracks = item?.trackExpiry ?? false;
    if (tracks && !/^\d{4}-\d{2}-\d{2}$/.test(line.expiresOn))
      throw new Error(
        `Enter the expiry date on line ${n}: ${item?.name ?? 'this item'} keeps its batches.`,
      );
    return [
      {
        orderLineId: line.orderLineId || null,
        productId: line.productId,
        unitId: line.unitId || null,
        quantityMilli: quantity.toString(),
        unitCostKobo: cost.toString(),
        batchNo: tracks ? line.batchNo.trim() || null : null,
        expiresOn: tracks ? line.expiresOn : null,
      },
    ];
  });
  if (lines.length === 0) throw new Error('Enter how many came of at least one item.');
  return {
    stationId,
    supplierId: form.supplierId,
    orderId: form.orderId || null,
    supplierInvoiceNo: form.supplierInvoiceNo.trim() || null,
    note: form.note.trim() || null,
    lines,
  };
}
