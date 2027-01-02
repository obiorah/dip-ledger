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
/**
 * INV-03, INV-10: a column a phone may leave out. PowerSync sends no key for a column that is null on the
 * device, so an upload takes a missing key as null.
 */
const fromDevice = <T extends z.ZodType>(schema: T) =>
  schema.optional().transform((value) => value ?? null);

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
  // INV-04, INV-09 (CTO, 29 Dec): one delivery may bring an order line with two expiry dates, so the line
  // may appear more than once, each time with its own expiry (and batch). Otherwise once.
  .refine(
    (lines) => {
      const parts = new Map<string, GoodsReceiptLineInput[]>();
      for (const line of lines)
        if (line.orderLineId)
          parts.set(line.orderLineId, [...(parts.get(line.orderLineId) ?? []), line]);
      return [...parts.values()].every(
        (same) =>
          same.length === 1 ||
          (same.every((line) => line.expiresOn !== null) &&
            new Set(same.map((line) => `${line.expiresOn}|${line.batchNo ?? ''}`)).size ===
              same.length),
      );
    },
    {
      message:
        'An order line is received twice in this receipt: give each part its own expiry date',
    },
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
  order_id: fromDevice(id.nullable()),
  supplier_invoice_no: fromDevice(optionalText(60)),
  note: fromDevice(optionalText(500)),
  lines: json.pipe(receiptLines),
});

/** The most receipts of a station that are listed at once. */
export const GOODS_RECEIPTS_LISTED = 300;

export const goodsReceiptQuery = z.object({
  stationId: id,
  status: z.enum(GOODS_RECEIPT_STATUSES).optional(),
  /** The newest this many, with their lines: a receipt may have a hundred. */
  limit: z.coerce.number().int().min(1).max(GOODS_RECEIPTS_LISTED).default(GOODS_RECEIPTS_LISTED),
});

/**
 * INV-03 (CTO, 1 Jan 2027): GET /mart/goods-receipts/recent — a station's latest receipts as the phone lists them,
 * read live with the person's own sign-in (the pattern of ADR 0011). No costs and no quantities: only what the
 * "Received lately" list shows, so a storekeeper sees nothing they may not.
 */
export const recentGoodsReceipts = z.object({
  receipts: z.array(
    z.object({
      id,
      supplierName: z.string(),
      orderNumber: z.string().nullable(),
      status: z.enum(GOODS_RECEIPT_STATUSES),
      receivedAt: z.string(),
      lineCount: z.number().int().nonnegative(),
    }),
  ),
});
export type RecentGoodsReceipts = z.infer<typeof recentGoodsReceipts>;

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

/**
 * INV-04, INV-05 (CTO, 29 Dec): an item counted while goods of it waited for approval. Whoever approves the
 * count or the receipt is warned, with both quantities (base thousandths), as one may already hold the other.
 * Sent only to a holder of stock.adjustment.approve at the station, as the figure counted is otherwise blind.
 */
export interface StockOverlap {
  productId: string;
  productName: string;
  unit: string;
  receiptId: string;
  receivedAt: string;
  /** The receipt's goods of the item, waiting. */
  waitingMilli: string;
  countId: string;
  /** The latest figure counted for the item in that count after the goods came. */
  countedMilli: string;
  countedAt: string;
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
  /**
   * INV-04 (CTO, 29 Dec): the order was cancelled. A phone that was offline received against it; the receipt
   * waits for approval for that reason, and the order stays cancelled.
   */
  orderCancelled: boolean;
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
  /** While it waits, to an approver: its items counted since it came (INV-04, INV-05). */
  overlaps: StockOverlap[];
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
  /**
   * Null while the item is in an open count, for anyone without stock.adjustment.approve at the station
   * (INV-05: the count is blind); they see "Being counted".
   */
  onHandMilli: string | null;
  /** INV-05: the item is in an open count at the station. */
  beingCounted: boolean;
  averageMillikobo: string | null;
  costMissing: boolean;
  /** INV-10: sent to this station by another and not arrived yet; not in its stock. */
  incomingMilli: string;
  /** INV-10: sent from this station to another and not arrived yet; already out of its stock. */
  outgoingMilli: string;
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

// ---------------------------------------------------------------------------------------------------
// Stock counts (INV-05, INV-06, BR-MRT-05)

export const STOCK_COUNT_STATUSES = [
  'open',
  'pending_approval',
  'posted',
  'rejected',
  'cancelled',
] as const;
export type StockCountStatus = (typeof STOCK_COUNT_STATUSES)[number];
export const STOCK_COUNT_KINDS = ['full', 'cycle'] as const;
export type StockCountKind = (typeof STOCK_COUNT_KINDS)[number];

/** A counted quantity in thousandths of the base unit: zero is a count too. */
const countedMilli = z.string().regex(/^\d{1,15}$/, 'Use a quantity of zero or more');

/**
 * INV-05: a count starts at a station: full (every shop item), or cycle (a category, or chosen items).
 * An opening count brings in a station's first stock (TODO(PRD-GAP), CTO default 28 Dec 2026). INV-06:
 * a double count has two people count each item blind; a recount of differences has an item that differs
 * from the ledger counted again, blind.
 */
export const stockCountStartInput = z
  .object({
    id: id.optional(),
    stationId: id,
    kind: z.enum(STOCK_COUNT_KINDS),
    opening: z.boolean().default(false),
    categoryId: id.nullable().default(null),
    productIds: z.array(id).max(5000).default([]),
    doubleCount: z.boolean().default(false),
    recountDifferences: z.boolean().default(false),
    note: optionalText(300).default(null),
  })
  .refine(
    ({ kind, categoryId, productIds }) =>
      kind === 'full' ? categoryId === null && productIds.length === 0 : true,
    { path: ['kind'], message: 'A full count covers every item: choose no category or items' },
  )
  .refine(
    ({ kind, categoryId, productIds }) =>
      kind === 'cycle' ? (categoryId === null) !== (productIds.length === 0) : true,
    { path: ['categoryId'], message: 'Choose a category or some items' },
  );
export type StockCountStartInput = z.infer<typeof stockCountStartInput>;

/**
 * INV-06: figures typed or scanned by one counter. `countedAt` is when the item was counted (the device's
 * time); left out in the back office, it is now. Round 2 is a recount. On an opening count, the cost of
 * one base unit, VAT included.
 */
export const stockCountEntryInput = z.object({
  id: id,
  productId: id,
  round: z.union([z.literal(1), z.literal(2)]).default(1),
  countedMilli,
  countedAt: z.iso.datetime({ offset: true }).optional(),
  unitCostKobo: kobo.nullable().default(null),
});
export type StockCountEntryInput = z.infer<typeof stockCountEntryInput>;

/**
 * INV-06: one figure counted on a phone, as it arrives through /sync/upload (the row's id is the entry's).
 * Who counted it is whoever was signed in when it was typed (DEV-03), never a column the phone sends.
 */
export const stockCountEntryUpload = z.object({
  count_id: id,
  product_id: id,
  round: z.union([z.literal(1), z.literal(2)]).default(1),
  counted_milli: countedMilli,
  counted_at: z.iso.datetime({ offset: true }),
  unit_cost_kobo: kobo.nullable().default(null),
});

export const stockCountEntriesInput = z.object({
  entries: z.array(stockCountEntryInput).min(1, 'Count an item').max(500),
});

export const stockCountQuery = z.object({
  stationId: id,
  status: z.enum(STOCK_COUNT_STATUSES).optional(),
});

/** INV-06: a count waiting for approval is approved (it posts) or rejected (stock stays as it was). */
export const stockCountDecisionInput = goodsReceiptDecisionInput;
export type StockCountDecision = GoodsReceiptDecision;

export const stockCountCancelInput = z.object({
  reason: z.string().trim().min(1, 'Say why').max(300),
});

/** One counted figure, shown to the person who typed it only while the count is open (blind). */
export interface StockCountEntryRow {
  id: string;
  round: 1 | 2;
  countedMilli: string;
  countedAt: string;
  unitCostKobo: string | null;
}

/**
 * One item of a count. While it is open, a counter sees only their own figures and where the item stands,
 * never what the ledger says or what another counter typed (INV-06). Once submitted, a holder of
 * stock.adjustment.approve or stock.count sees the figure that stands and its difference; its value only
 * with supplier.manage.
 */
export interface StockCountItemRow {
  productId: string;
  productName: string;
  unit: string;
  barcodes: string[];
  state: 'not_counted' | 'second_count' | 'recount' | 'ready';
  /** How many people have counted it (round 1). */
  counters: number;
  mine: StockCountEntryRow[];
  countedMilli: string | null;
  countedAt: string | null;
  systemMilli: string | null;
  differenceMilli: string | null;
  /** The difference without its sign at average cost (kobo), with supplier.manage; null otherwise. */
  valueKobo: string | null;
  costMissing: boolean;
  /** On an opening count, once submitted, with supplier.manage: the cost of one base unit typed (kobo). */
  typedCostKobo: string | null;
  /** Beside it: the item's average cost of one base unit when counted (kobo); null when never received. */
  averageKobo: string | null;
  /**
   * INV-04, INV-05 (CTO, 29 Dec): while the count is open, the goods of the item waiting for approval at the
   * station (base thousandths): they are not in stock, so the counter is told not to count them. "0" if none.
   */
  waitingMilli: string;
}

export interface StockCountRow {
  id: string;
  stationId: string;
  stationName: string;
  kind: StockCountKind;
  opening: boolean;
  categoryName: string | null;
  doubleCount: boolean;
  recountDifferences: boolean;
  note: string | null;
  status: StockCountStatus;
  startedAt: string;
  startedByName: string | null;
  submittedAt: string | null;
  submittedByName: string | null;
  decidedAt: string | null;
  decidedByName: string | null;
  decisionNote: string | null;
  postedAt: string | null;
  itemCount: number;
  countedCount: number;
  /** Once submitted: the sum of the differences without their signs, with supplier.manage (kobo). */
  valueKobo: string | null;
  costMissing: boolean;
  /** Whether the person asking may approve it now (INV-06, ROLE-03), worked out on the server. */
  mayDecide: boolean;
}

export interface StockCountDetail extends StockCountRow {
  items: StockCountItemRow[];
  /** Once submitted, to an approver: items counted while goods of them waited for approval (INV-04). */
  overlaps: StockOverlap[];
}

// ---------------------------------------------------------------------------------------------------
// Write-offs and the station's adjustment limit (INV-06, INV-07)

export const WRITE_OFF_REASONS = ['damaged', 'expired', 'internal_use', 'theft', 'other'] as const;
export type WriteOffReasonCode = (typeof WRITE_OFF_REASONS)[number];
export const WRITE_OFF_STATUSES = ['pending_approval', 'posted', 'rejected'] as const;
export type StockWriteOffStatus = (typeof WRITE_OFF_STATUSES)[number];

/** INV-07: goods taken off stock, in the item's base unit. "Other" says what happened. */
const writeOffFields = {
  productId: id,
  quantityMilli: milli,
  reason: z.enum(WRITE_OFF_REASONS),
  note: z.string().trim().max(500).default(''),
};
const otherNeedsNote = ({ reason, note }: { reason: WriteOffReasonCode; note: string }) =>
  reason !== 'other' || note.length > 0;

/** INV-07: a write-off asked for in the back office. Its id is made by the client (UUIDv7). */
export const stockWriteOffInput = z
  .object({ id, stationId: id, ...writeOffFields })
  .refine(otherNeedsNote, { path: ['note'], message: 'Say what happened' });
export type StockWriteOffInput = z.infer<typeof stockWriteOffInput>;

/**
 * INV-07: a write-off asked for on a phone, through /sync/upload, at its station when the row was made
 * (DEV-03). Who asked is whoever was signed in, never a column the phone sends.
 */
export const stockWriteOffUpload = z
  .object({
    product_id: id,
    quantity_milli: milli,
    reason: z.enum(WRITE_OFF_REASONS),
    note: z.string().trim().max(500).default(''),
  })
  .refine(otherNeedsNote, { path: ['note'], message: 'Say what happened' });

/**
 * BR-MRT-03, ADR 0037: whole drums opened on a phone, through /sync/upload. The item and the litres are what the phone
 * showed; the server compares them with the drum item's own setup and never takes litres from a phone.
 */
export const stockDrumOpeningUpload = z
  .object({
    product_id: id,
    /** Whole drums, in thousandths of the drum item's base unit. */
    drums_milli: milli,
    into_product_id: id,
    /** The litres in one drum as shown, thousandths. */
    litres_each_milli: milli,
    note: z.string().trim().max(500).default(''),
  })
  .refine((opening) => BigInt(opening.drums_milli) % 1000n === 0n, {
    path: ['drums_milli'],
    message: 'Only whole drums are opened',
  });

export const stockWriteOffQuery = z.object({
  stationId: id,
  status: z.enum(WRITE_OFF_STATUSES).optional(),
});

/** INV-07: a write-off waiting for approval is approved (it posts) or rejected (stock stays). */
export const stockWriteOffDecisionInput = goodsReceiptDecisionInput;

export interface StockWriteOffRow {
  id: string;
  stationId: string;
  stationName: string;
  productId: string;
  productName: string;
  unit: string;
  quantityMilli: string;
  reason: WriteOffReasonCode;
  note: string | null;
  /** POS-09: a damaged item brought back at the till; it never came back into stock, so none leaves. */
  fromReturn: boolean;
  status: StockWriteOffStatus;
  requestedAt: string;
  requestedBy: string;
  requestedByName: string | null;
  decidedAt: string | null;
  decidedByName: string | null;
  decisionNote: string | null;
  /** Its value at the average cost when asked for (kobo), with supplier.manage; null otherwise. */
  valueKobo: string | null;
  /** The item had no cost when it was asked for, so its value is unknown. */
  costMissing: boolean;
  /** The documents row of its photo, if one was taken. */
  photoId: string | null;
  /** Whether the person asking may decide it now (INV-07, ROLE-03), worked out on the server. */
  mayDecide: boolean;
}

/** INV-06, INV-07: the station's adjustment limit; only an owner sets it, and the change is audited. */
export const stockAdjustmentLimitInput = z.object({
  stationId: id,
  limitKobo: kobo,
});
export type StockAdjustmentLimitInput = z.infer<typeof stockAdjustmentLimitInput>;

export interface StockAdjustmentLimitRow {
  stationId: string;
  limitKobo: string;
  /** False while the station keeps the PRD's default (₦20,000). */
  set: boolean;
  effectiveFrom: string | null;
  setByName: string | null;
}

// ---------------------------------------------------------------------------------------------------
// Transfers between stations (INV-10)

export const STOCK_TRANSFER_STATUSES = [
  'sent',
  'received',
  'received_with_differences',
  'taken_back',
] as const;
export type StockTransferStatus = (typeof STOCK_TRANSFER_STATUSES)[number];

/** INV-10: the items sent, in each one's base unit, each item once. */
const transferLines = z
  .array(z.object({ productId: id, quantityMilli: milli }))
  .min(1, 'Add an item')
  .max(200)
  .refine((lines) => new Set(lines.map((line) => line.productId)).size === lines.length, {
    message: 'An item is in this transfer twice: put it on one line',
  });

/** INV-10: what arrived of each line, zero or more; every line of the transfer once. */
const arrivalLines = z
  .array(
    z.object({
      lineId: id,
      receivedMilli: z.string().regex(/^\d{1,15}$/, 'Use a quantity of zero or more'),
    }),
  )
  .min(1)
  .max(200)
  .refine((lines) => new Set(lines.map((line) => line.lineId)).size === lines.length, {
    message: 'A line is received twice',
  });

/** INV-10: stock sent from the back office. Its id is made by the client (UUIDv7). */
export const stockTransferInput = z
  .object({
    id,
    stationId: id,
    toStationId: id,
    note: optionalText(500),
    lines: transferLines,
  })
  .refine(({ stationId, toStationId }) => stationId !== toStationId, {
    path: ['toStationId'],
    message: 'Choose another station to send to',
  });
export type StockTransferInput = z.infer<typeof stockTransferInput>;

/**
 * INV-10: a row of `stock_transfers` from a phone, sent from its station when the row was made (DEV-03);
 * the lines come as JSON. Who sent it is whoever was signed in, never a column the phone sends.
 */
export const stockTransferUpload = z.object({
  to_station_id: id,
  note: fromDevice(optionalText(500)),
  lines: json.pipe(transferLines),
});

/** INV-10: the arrival of a transfer, from the receiving station's back office. */
export const stockTransferArrivalInput = z.object({
  id,
  note: optionalText(500),
  lines: arrivalLines,
});
export type StockTransferArrivalInput = z.infer<typeof stockTransferArrivalInput>;

/**
 * INV-10 (CTO, 1 Jan 2027): taking back a transfer sent by mistake, while it is on the way, from the
 * sending station's back office. A reason is required.
 * TODO(PRD-GAP): the PRD names no way to cancel a transfer.
 */
export const stockTransferTakeBackInput = z.object({
  reason: z.string().trim().min(1, 'Say why it is taken back').max(500),
});
export type StockTransferTakeBackInput = z.infer<typeof stockTransferTakeBackInput>;

/** INV-10: a row of `stock_transfer_arrivals` from the receiving station's phone, dated when it was made. */
export const stockTransferArrivalUpload = z.object({
  transfer_id: id,
  note: fromDevice(optionalText(500)),
  lines: json.pipe(arrivalLines),
});

export const stockTransferQuery = z.object({
  stationId: id,
  status: z.enum(STOCK_TRANSFER_STATUSES).optional(),
});

export interface StockTransferLineRow {
  id: string;
  productId: string;
  productName: string;
  unit: string;
  quantityMilli: string;
  /** Null until it arrives. */
  receivedMilli: string | null;
}

/** INV-10: a transfer as either station sees it. No cost: it moves at the sender's average, on the server. */
export interface StockTransferRow {
  id: string;
  fromStationId: string;
  fromStationName: string;
  toStationId: string;
  toStationName: string;
  status: StockTransferStatus;
  note: string | null;
  sentAt: string;
  sentByName: string | null;
  arrivedAt: string | null;
  receivedByName: string | null;
  arrivalNote: string | null;
  lines: StockTransferLineRow[];
  /** Whether the person asking may record its arrival now: stock.transfer at the receiver, still on the way. */
  mayReceive: boolean;
  /** INV-10: whether they may take it back now: stock.transfer at the sender, still on the way. */
  mayTakeBack: boolean;
  /** INV-10: when it was taken back, by whom and why; null while not taken back. */
  takenBackAt: string | null;
  takenBackByName: string | null;
  takeBackReason: string | null;
}

// ---------------------------------------------------------------------------------------------------
// Low stock and reorder (INV-08), near expiry (INV-09)

/** INV-08: an item at or below its reorder level at the station, with what to order to reach the target. */
export interface ReorderRow {
  productId: string;
  productName: string;
  unit: string;
  onHandMilli: string;
  reorderLevelMilli: string;
  /** TODO(PRD-GAP): no target is kept per item yet; twice the reorder level. */
  targetLevelMilli: string;
  /** INV-10: sent to the station by transfer and not arrived yet; shown, not taken off the suggestion. */
  incomingMilli: string;
  /** The pack it was last received in at the station, else the base unit. */
  packName: string;
  packFactorMilli: string;
  /** Whole packs to order (rounded up), and the same in thousandths of the base unit. */
  suggestedPacks: string;
  suggestedBaseMilli: string;
  /** Who it was last received from at the station, if anyone. */
  lastSupplierId: string | null;
  lastSupplierName: string | null;
}

export interface ReorderList {
  stationId: string;
  rows: ReorderRow[];
  /** INV-05: items in an open count are left out for anyone who may not see counted stock. */
  beingCounted: number;
}

/** INV-09: a batch still in stock that expires within the tenant's window, or has expired. */
export interface NearExpiryRow {
  productId: string;
  productName: string;
  unit: string;
  batchNo: string | null;
  expiresOn: string;
  remainingMilli: string;
  expired: boolean;
}

export interface NearExpiryList {
  stationId: string;
  /** The trading day the window starts from. */
  today: string;
  days: number;
  rows: NearExpiryRow[];
}

/** INV-09: the tenant's near-expiry window. */
export const stockAlertSettingsInput = z.object({
  nearExpiryDays: z
    .number()
    .int('Use whole days')
    .min(1, 'Use at least 1 day')
    .max(365, 'Use at most 365 days'),
});
export type StockAlertSettings = z.infer<typeof stockAlertSettingsInput>;

// ---------------------------------------------------------------------------------------------------
// INV-12: supplier invoices, payments and the statement. All with supplier.manage; never on a phone.

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date');
const positiveKobo = z.string().regex(/^[1-9]\d{0,14}$/, 'Use an amount above zero');
const reason = z.string().trim().min(1, 'Give a reason').max(500);

/**
 * INV-12: a line of an invoice that is no goods: above zero, and a discount is taken off. Its note says what it is for.
 */
export const supplierInvoiceCharge = z.object({
  kind: z.enum(['delivery', 'other', 'discount']),
  amountKobo: positiveKobo,
  note: z.string().trim().min(1, 'Say what each charge or discount is for').max(200),
});
export type SupplierInvoiceCharge = z.infer<typeof supplierInvoiceCharge>;

/** INV-12: an invoice recorded from posted receipts of one supplier: their value, with its charges and discounts. */
export const supplierInvoiceInput = z.object({
  id,
  invoiceNo: z.string().trim().min(1, 'Give the invoice number').max(60),
  invoiceDate: day,
  receiptIds: z.array(id).min(1, 'Choose the goods received this invoice is for').max(100),
  charges: z.array(supplierInvoiceCharge).max(20, 'Use at most 20 of these lines').default([]),
  note: optionalText(500),
});
export type SupplierInvoiceInput = z.infer<typeof supplierInvoiceInput>;

export const SUPPLIER_PAYMENT_METHODS = ['bank', 'cash', 'transfer'] as const;
export type SupplierPaymentMethod = (typeof SUPPLIER_PAYMENT_METHODS)[number];

/** INV-12: a payment to a supplier, split over its invoices; the amount is the sum of the parts. */
export const supplierPaymentInput = z.object({
  id,
  paidOn: day,
  method: z.enum(SUPPLIER_PAYMENT_METHODS),
  reference: optionalText(120),
  note: optionalText(500),
  allocations: z
    .array(z.object({ invoiceId: id, amountKobo: positiveKobo }))
    .min(1, 'Say which invoices this pays')
    .max(100),
});
export type SupplierPaymentInput = z.infer<typeof supplierPaymentInput>;

/** INV-12: an invoice voided or a payment reversed, with the reason. */
export const supplierMoneyReasonInput = z.object({ reason });

/** INV-12: a posted receipt of the supplier not on a live invoice yet, with its value as received. */
export interface ReceiptToInvoice {
  id: string;
  stationId: string;
  stationName: string;
  receivedAt: string;
  tradingDay: string;
  supplierInvoiceNo: string | null;
  orderNumber: string | null;
  valueKobo: string;
}

export const AGEING_BUCKET_LABEL = {
  not_due: 'Not due',
  days_1_30: '1–30 days',
  days_31_60: '31–60 days',
  days_61_90: '61–90 days',
  over_90: 'Over 90 days',
} as const;
export type AgeingBucketKey = keyof typeof AGEING_BUCKET_LABEL;
export type SupplierAgeingRow = Record<AgeingBucketKey, string>;

export interface SupplierInvoiceRow {
  id: string;
  supplierId: string;
  invoiceNo: string;
  invoiceDate: string;
  dueOn: string;
  amountKobo: string;
  /** Paid by payments not reversed. */
  paidKobo: string;
  /** Still owed: nothing on a voided invoice. */
  outstandingKobo: string;
  /** Past the due date today; 0 or less is not due. */
  daysOverdue: number;
  bucket: AgeingBucketKey;
  note: string | null;
  createdAt: string;
  createdByName: string | null;
  voidedAt: string | null;
  voidedByName: string | null;
  voidReason: string | null;
  receipts: { id: string; stationName: string; receivedAt: string; amountKobo: string }[];
  /** What it has besides its receipts, in the order typed. */
  charges: SupplierInvoiceCharge[];
}

export interface SupplierPaymentRow {
  id: string;
  supplierId: string;
  paidOn: string;
  method: SupplierPaymentMethod;
  amountKobo: string;
  reference: string | null;
  note: string | null;
  createdAt: string;
  createdByName: string | null;
  reversedAt: string | null;
  reversedByName: string | null;
  reverseReason: string | null;
  allocations: { invoiceId: string; invoiceNo: string; amountKobo: string }[];
}

/** INV-12: one line of the statement, oldest first; the balance is what is owed after it. */
export interface SupplierStatementLine {
  on: string;
  kind: 'invoice' | 'invoice_void' | 'payment' | 'payment_reversal';
  reference: string;
  /** What the business owes more. */
  debitKobo: string;
  /** What the business owes less. */
  creditKobo: string;
  balanceKobo: string;
}

export interface SupplierStatement {
  supplierId: string;
  supplierName: string;
  paymentTermsDays: number;
  today: string;
  balanceKobo: string;
  ageing: SupplierAgeingRow;
  invoices: SupplierInvoiceRow[];
  payments: SupplierPaymentRow[];
  lines: SupplierStatementLine[];
}

/** INV-12, INV-S6: every supplier's balance in one place. */
export interface SupplierBalanceRow {
  supplierId: string;
  supplierName: string;
  balanceKobo: string;
  /** Owed past the due date. */
  overdueKobo: string;
  /** The earliest due date of what is still owed, or null when nothing is. */
  oldestDueOn: string | null;
  ageing: SupplierAgeingRow;
}

// ---------------------------------------------------------------------------------------------------
// INV-13: the stock valuation at a past date; INV-01: an item's movements. The valuation needs supplier.manage.

/** INV-13: a station's valuation at the end of a trading day; today when the day is left out. */
export const stockValuationQuery = z.object({ stationId: id, day: day.optional() });
export type StockValuationQuery = z.infer<typeof stockValuationQuery>;

export interface StockValuationRow {
  productId: string;
  productName: string;
  unit: string;
  onHandMilli: string;
  /** Per base unit; null is "Cost missing", never ₦0. */
  averageMillikobo: string | null;
  /** On hand × average, half-up; null when the cost is missing. */
  valueKobo: string | null;
}

export interface StockValuation {
  stationId: string;
  stationName: string;
  /** The trading day valued, at its end (or now, for today). */
  day: string;
  today: string;
  /** The moment the ledger is cut at. */
  at: string;
  /** The items whose cost is known. */
  totalValueKobo: string;
  /** Items with stock and no cost: not in the total. */
  costMissing: number;
  rows: StockValuationRow[];
  /**
   * INV-10, INV-13 (CTO, 1 Jan): goods sent from this station and not arrived by then, at the cost they
   * left with. They are in neither station's valuation: a separate line, never in `totalValueKobo`.
   */
  onTheWay: {
    totalValueKobo: string;
    costMissing: number;
    rows: {
      productId: string;
      productName: string;
      unit: string;
      quantityMilli: string;
      /** Null is "Cost missing". */
      valueKobo: string | null;
    }[];
  };
}

/** INV-01: the kinds of stock-ledger entry, as STOCK_ENTRY_TYPES in @dip-ledger/domain, with their words. */
export const STOCK_MOVEMENT_LABEL = {
  sale: 'Sale',
  sale_void: 'Sale voided',
  return: 'Return',
  receipt: 'Goods received',
  opening: 'Opening stock',
  count: 'Count',
  count_correction: 'Count correction',
  write_off: 'Write-off',
  transfer_out: 'Sent to another station',
  transfer_in: 'Received from another station',
  transfer_back: 'Transfer taken back',
  drum_out: 'Drum opened',
  drum_in: 'From an opened drum',
  reversal: 'Reversed',
} as const;
export type StockMovementType = keyof typeof STOCK_MOVEMENT_LABEL;

/** INV-01: one entry of an item's stock ledger at a station, in the order entries count. */
export interface StockMovementRow {
  id: string;
  type: StockMovementType;
  /** When it counts: a reversal at the time of the entry it reverses. */
  countsAt: string;
  /** When it was recorded. */
  occurredAt: string;
  quantityMilli: string;
  onHandAfterMilli: string;
  reversesId: string | null;
}

export interface StockMovements {
  productId: string;
  productName: string;
  unit: string;
  stationId: string;
  onHandMilli: string;
  /** How many entries the item has at the station; `rows` are the latest of them. */
  total: number;
  rows: StockMovementRow[];
}
