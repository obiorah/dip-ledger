// INV-10: the back office's transfer and arrival forms, turned into what the API takes. Pure, so the tests
// can check them without a page.
import {
  arrivalNeedsAsking,
  formatQuantity,
  parseQuantity,
  pluralUnitName,
  quantityWithUnit,
} from '@dip-ledger/domain';
import type {
  StockTransferArrivalInput,
  StockTransferInput,
  StockTransferRow,
  StockTransferStatus,
} from '@dip-ledger/contracts';

export const TRANSFER_STATUS_LABEL: Record<StockTransferStatus, string> = {
  sent: 'On the way',
  received: 'Arrived',
  received_with_differences: 'Arrived with differences',
  taken_back: 'Taken back',
};

export interface TransferFormLine {
  productId: string;
  quantity: string;
}

export interface TransferForm {
  toStationId: string;
  lines: TransferFormLine[];
  note: string;
}

export const NO_TRANSFER: TransferForm = {
  toStationId: '',
  lines: [{ productId: '', quantity: '' }],
  note: '',
};

/** INV-10: the form's transfer, or an error that says what to put right. Lines left empty are dropped. */
export function transferInputOf(
  stationId: string,
  form: TransferForm,
  unitOf: (productId: string) => string,
  makeId: () => string,
): StockTransferInput {
  if (!form.toStationId) throw new Error('Choose the station to send to.');
  if (form.toStationId === stationId) throw new Error('Choose another station to send to.');
  const used = form.lines.filter((line) => line.productId || line.quantity.trim());
  if (used.length === 0) throw new Error('Add at least one item, with how many.');
  const seen = new Set<string>();
  const lines = used.map((line) => {
    if (!line.productId) throw new Error('Choose the item on every line.');
    if (seen.has(line.productId))
      throw new Error('An item is in this transfer twice: put it on one line.');
    seen.add(line.productId);
    const quantity = parseQuantity(line.quantity.trim());
    if (quantity === null || quantity <= 0n)
      throw new Error(`Enter how many ${unitOf(line.productId)} are sent, more than nothing.`);
    return { productId: line.productId, quantityMilli: quantity.toString() };
  });
  return { id: makeId(), stationId, toStationId: form.toStationId, note: form.note.trim(), lines };
}

/** INV-10: what arrived, typed per line; the sent quantity until someone types. */
export function arrivalInputOf(
  transfer: StockTransferRow,
  typed: Record<string, string>,
  note: string,
  makeId: () => string,
): StockTransferArrivalInput {
  const lines = transfer.lines.map((line) => {
    const text = (typed[line.id] ?? '').trim();
    const received = parseQuantity(text);
    if (text === '' || received === null || received < 0n)
      throw new Error(
        `Enter how many ${pluralUnitName(line.unit)} of ${line.productName} arrived, or 0 if none did.`,
      );
    return { lineId: line.id, receivedMilli: received.toString() };
  });
  return { id: makeId(), note: note.trim(), lines };
}

/** INV-10: whether what was typed differs from what was sent, so both managers will be told. */
export function arrivalDiffers(transfer: StockTransferRow, typed: Record<string, string>): boolean {
  return transfer.lines.some((line) => {
    const received = parseQuantity((typed[line.id] ?? '').trim());
    return received !== null && received !== BigInt(line.quantityMilli);
  });
}

/**
 * INV-10 (CTO, 1 Jan): the questions the form asks once before it records an arrival of more than was sent,
 * or of nothing; it never refuses or holds one. TODO(PRD-GAP): should more than was sent need approval?
 */
export function arrivalQuestions(
  transfer: StockTransferRow,
  typed: Record<string, string>,
): string[] {
  return transfer.lines.flatMap((line) => {
    const received = parseQuantity((typed[line.id] ?? '').trim());
    const sent = BigInt(line.quantityMilli);
    if (received === null || received < 0n || !arrivalNeedsAsking(sent, received)) return [];
    return [
      `${line.productName}: ${quantityWithUnit(sent, line.unit)} was sent. Record ${formatQuantity(received)} as arrived?`,
    ];
  });
}
