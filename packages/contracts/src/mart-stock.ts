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
