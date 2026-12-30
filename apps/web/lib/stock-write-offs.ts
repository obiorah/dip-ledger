// INV-06, INV-07: the back office's write-off form and the station's adjustment limit, turned into what the
// API takes. Pure, so the tests can check them without a page.
import { parseNaira, parseQuantity } from '@dip-ledger/domain';
import type {
  StockWriteOffInput,
  StockWriteOffStatus,
  WriteOffReasonCode,
} from '@dip-ledger/contracts';

export const WRITE_OFF_REASON_LABEL: Record<WriteOffReasonCode, string> = {
  damaged: 'Damaged',
  expired: 'Expired',
  internal_use: 'Used at the station',
  theft: 'Theft',
  other: 'Other',
};

export const WRITE_OFF_STATUS_LABEL: Record<StockWriteOffStatus, string> = {
  pending_approval: 'Waits for approval',
  posted: 'Taken off stock',
  rejected: 'Rejected',
};

export interface WriteOffForm {
  productId: string;
  quantity: string;
  reason: WriteOffReasonCode | '';
  note: string;
}

export const NO_WRITE_OFF: WriteOffForm = { productId: '', quantity: '', reason: '', note: '' };

/** INV-07: the form's write-off, or an error that says what to put right. */
export function writeOffInputOf(
  stationId: string,
  form: WriteOffForm,
  unit: string,
  makeId: () => string,
): StockWriteOffInput {
  if (!form.productId) throw new Error('Choose the item.');
  const quantity = parseQuantity(form.quantity.trim());
  if (quantity === null || quantity <= 0n)
    throw new Error(`Enter how many ${unit} are written off, more than nothing.`);
  if (!form.reason) throw new Error('Choose why the goods are written off.');
  const note = form.note.trim();
  if (form.reason === 'other' && !note) throw new Error('Say what happened.');
  return {
    id: makeId(),
    stationId,
    productId: form.productId,
    quantityMilli: quantity.toString(),
    reason: form.reason,
    note,
  };
}

/** INV-06: the limit an owner types, in naira, as kobo. */
export function limitKoboOf(text: string): string {
  const kobo = parseNaira(text.trim());
  if (kobo === null || kobo <= 0n) throw new Error('Enter the limit in naira, more than nothing.');
  return kobo.toString();
}
