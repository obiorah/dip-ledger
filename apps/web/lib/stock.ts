// INV-02, INV-11: what the Shop stock page turns its forms into. Amounts are typed in naira and kept in
// kobo; quantities are typed as numbers and kept in thousandths (BR-NUM).
import { parseNaira, parseQuantity } from '@dip-ledger/domain';
import type {
  PurchaseOrderInput,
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
