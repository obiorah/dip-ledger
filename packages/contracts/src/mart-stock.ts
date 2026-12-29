import { z } from 'zod';

// P1.6 mart stock: suppliers (INV-11) and purchase orders (INV-02). Amounts are strings of kobo,
// quantities strings of thousandths.

const id = z.guid('An id is missing');
const kobo = z.string().regex(/^\d{1,15}$/, 'Use an amount of zero or more');
const milli = z.string().regex(/^[1-9]\d{0,14}$/, 'Use a quantity above zero');
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value === '' ? null : value))
    .nullable();

/** INV-11: a supplier's details. Bank details and terms are seen and changed with supplier.manage only. */
export const supplierInput = z.object({
  name: z.string().trim().min(1, 'Give the supplier a name').max(120),
  contactName: optionalText(120),
  phone: optionalText(40),
  email: z
    .union([z.literal(''), z.email('Use an email address').max(200)])
    .transform((value) => (value === '' ? null : value))
    .nullable(),
  address: optionalText(300),
  paymentTermsDays: z.number().int().min(0).max(365),
  bankName: optionalText(120),
  bankAccountNumber: z
    .union([z.literal(''), z.string().regex(/^\d{10}$/, 'A NUBAN account number has 10 digits')])
    .transform((value) => (value === '' ? null : value))
    .nullable(),
  bankAccountName: optionalText(120),
});
export type SupplierInput = z.infer<typeof supplierInput>;

export const supplierListQuery = z.object({ archived: z.enum(['true', 'false']).optional() });
export const supplierArchiveInput = z.object({ archived: z.boolean() });

/** INV-11: a supplier as the back office lists it. The `bank*` and terms are null without supplier.manage. */
export interface SupplierRow {
  id: string;
  name: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  paymentTermsDays: number | null;
  bankName: string | null;
  bankAccountNumber: string | null;
  bankAccountName: string | null;
  archivedAt: string | null;
}

/** A shop item as orders, receipts and counts choose it: its base unit and the packs it comes in. */
export interface StockItemOption {
  id: string;
  name: string;
  /** The base unit stock is kept in (BR-MRT-02). */
  unit: string;
  trackExpiry: boolean;
  packs: { id: string; name: string; factorMilli: string }[];
}

export const PURCHASE_ORDER_STATUSES = [
  'draft',
  'sent',
  'partly_received',
  'received',
  'cancelled',
] as const;
export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATUSES)[number];

export const purchaseOrderLineInput = z.object({
  productId: id,
  /** A pack of the item, or null for its base unit. */
  unitId: id.nullable(),
  quantityMilli: milli,
  /** Cost of one unit, with VAT: what the business pays. */
  unitCostKobo: kobo,
});

/** INV-02: a new order, saved as a draft. */
export const purchaseOrderInput = z
  .object({
    stationId: id,
    supplierId: id,
    expectedOn: z.iso.date('Use a date').nullable(),
    note: optionalText(500),
    lines: z.array(purchaseOrderLineInput).min(1, 'Add an item').max(200),
  })
  .refine(
    ({ lines }) =>
      new Set(lines.map((line) => `${line.productId}:${line.unitId ?? ''}`)).size === lines.length,
    { path: ['lines'], message: 'An item and unit is on the order twice' },
  );
export type PurchaseOrderInput = z.infer<typeof purchaseOrderInput>;

export const purchaseOrderQuery = z.object({
  stationId: id,
  status: z.enum(PURCHASE_ORDER_STATUSES).optional(),
});

/** INV-02: send the order: email it to the supplier as a PDF, or only mark it sent. */
export const purchaseOrderSendInput = z.object({
  email: z
    .union([z.literal(''), z.email('Use an email address').max(200)])
    .transform((value) => (value === '' ? null : value))
    .nullable(),
});
export type PurchaseOrderSendInput = z.infer<typeof purchaseOrderSendInput>;

export const purchaseOrderCancelInput = z.object({
  reason: z.string().trim().min(1, 'Say why').max(300),
});

export interface PurchaseOrderLineRow {
  id: string;
  lineNo: number;
  productId: string;
  productName: string;
  unitId: string | null;
  unitName: string;
  factorMilli: string;
  quantityMilli: string;
  unitCostKobo: string;
  /** quantity × unit cost, rounded once. */
  lineTotalKobo: string;
  /** INV-03: posted receipts against the line, in thousandths of the item's base unit. */
  receivedBaseMilli: string;
  /** INV-04: receipts against the line waiting for approval, in thousandths of the base unit. */
  waitingBaseMilli: string;
}

export interface PurchaseOrderRow {
  id: string;
  stationId: string;
  stationName: string;
  supplierId: string;
  supplierName: string;
  /** PO-00001 */
  number: string;
  status: PurchaseOrderStatus;
  expectedOn: string | null;
  note: string | null;
  totalKobo: string;
  createdAt: string;
  createdByName: string | null;
  sentAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  lines: PurchaseOrderLineRow[];
  /** The latest email of the order, if any. */
  email: { address: string; status: 'pending' | 'sent' | 'failed'; sentAt: string | null } | null;
}

// ---------------------------------------------------------------------------------------------------
// Goods receipts (INV-03, INV-04, BR-MRT-01)

/** A column that holds JSON text: a receipt's lines arrive with it from a device, as one change. */
const json = z
  .string()
  .max(60_000)
  .transform((text, context) => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      context.addIssue({ code: 'custom', message: 'A list in this record cannot be read' });
      return z.NEVER;
    }
  });

export const GOODS_RECEIPT_STATUSES = [
  'posted',
  'pending_approval',
  'rejected',
  'reversed',
] as const;
export type GoodsReceiptStatus = (typeof GOODS_RECEIPT_STATUSES)[number];

/**
 * INV-03: one line received. Against an order the line names its order line, and its item and unit are the
 * order line's. The cost of one unit is what the business pays, VAT included (TODO(PRD-GAP), CTO default
 * 28 Dec 2026). Batch and expiry only for an item that tracks expiry, where the expiry is needed.
 */
export const goodsReceiptLineInput = z.object({
  orderLineId: id.nullable(),
  productId: id,
  /** A pack of the item, or null for its base unit. */
  unitId: id.nullable(),
  quantityMilli: milli,
  unitCostKobo: kobo,
  batchNo: optionalText(60),
  expiresOn: z.iso.date('Use a date').nullable(),
});
export type GoodsReceiptLineInput = z.infer<typeof goodsReceiptLineInput>;

const receiptLines = z
  .array(goodsReceiptLineInput)
  .min(1, 'Add an item')
  .max(200)
  .refine(
    (lines) => {
      const ordered = lines.flatMap((line) => (line.orderLineId ? [line.orderLineId] : []));
      return new Set(ordered).size === ordered.length;
    },
    { message: 'An order line is received twice in this receipt' },
  );

const receiptFields = {
  supplierId: id,
  /** The order received against, or null for goods that came without one. */
  orderId: id.nullable(),
  /** INV-03: the supplier's invoice or delivery note number. */
  supplierInvoiceNo: optionalText(60),
  note: optionalText(500),
};

/** INV-03: goods received in the back office, at a station. */
export const goodsReceiptInput = z.object({
  stationId: id,
  ...receiptFields,
  lines: receiptLines,
});
export type GoodsReceiptInput = z.infer<typeof goodsReceiptInput>;

/**
 * INV-03: a row of `goods_receipts` from a device, received at its station when the row was made (DEV-03);
 * the lines come as JSON.
 */
export const goodsReceiptUpload = z.object({
  supplier_id: id,
  order_id: id.nullable(),
  supplier_invoice_no: optionalText(60),
  note: optionalText(500),
  lines: json.pipe(receiptLines),
});

export const goodsReceiptQuery = z.object({
  stationId: id,
  status: z.enum(GOODS_RECEIPT_STATUSES).optional(),
});

/** INV-04: a receipt above its order is approved (it posts) or rejected (the goods go back). */
export const goodsReceiptDecisionInput = z
  .object({
    decision: z.enum(['approve', 'reject']),
    note: z.string().trim().max(300).default(''),
  })
  .refine(({ decision, note }) => decision === 'approve' || note.length > 0, {
    path: ['note'],
    message: 'Say why it is rejected',
  });
export type GoodsReceiptDecision = z.infer<typeof goodsReceiptDecisionInput>;

/** A wrong receipt is reversed whole, with a reason, and entered again (TODO(PRD-GAP), CTO default). */
export const goodsReceiptReverseInput = z.object({
  reason: z.string().trim().min(1, 'Say why').max(300),
});

export interface GoodsReceiptLineRow {
  id: string;
  lineNo: number;
  orderLineId: string | null;
  productId: string;
  productName: string;
  unitName: string;
  factorMilli: string;
  quantityMilli: string;
  unitCostKobo: string;
  /** quantity × unit cost, rounded once. */
  lineTotalKobo: string;
  batchNo: string | null;
  expiresOn: string | null;
  /** INV-04: more than 10% above its order line. */
  quantityOver: boolean;
  costOver: boolean;
}

export interface GoodsReceiptRow {
  id: string;
  stationId: string;
  stationName: string;
  supplierId: string;
  supplierName: string;
  orderId: string | null;
  /** PO-00001, when received against an order. */
  orderNumber: string | null;
  supplierInvoiceNo: string | null;
  note: string | null;
  status: GoodsReceiptStatus;
  receivedAt: string;
  tradingDay: string;
  receivedBy: string;
  receivedByName: string | null;
  decidedAt: string | null;
  decidedByName: string | null;
  decisionNote: string | null;
  reversedAt: string | null;
  reversedByName: string | null;
  reverseReason: string | null;
  totalKobo: string;
  lines: GoodsReceiptLineRow[];
}

/**
 * INV-01, BR-MRT-01: an item's stock at a station now. The average cost of one base unit (millikobo) is
 * shown with supplier.manage only, and is null otherwise; `costMissing` says the item was never received at
 * a price ("Cost missing", never ₦0) and is shown to everyone.
 */
export interface StockLevelRow {
  productId: string;
  productName: string;
  unit: string;
  onHandMilli: string;
  averageMillikobo: string | null;
  costMissing: boolean;
}

/** INV-11: what a supplier charged for an item, from posted receipts, newest first. */
export interface SupplierPriceRow {
  lineId: string;
  receiptId: string;
  receivedAt: string;
  stationName: string;
  productId: string;
  productName: string;
  unitName: string;
  unitCostKobo: string;
}
