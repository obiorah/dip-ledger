// INV-12: the forms for supplier invoices and payments, turned into what the API takes. No maths of its own
// beyond adding typed amounts: the API decides what is owed.
import { formatNaira, parseNaira } from '@dip-ledger/domain';
import {
  supplierInvoiceInput,
  supplierPaymentInput,
  type SupplierInvoiceInput,
  type SupplierInvoiceRow,
  type SupplierPaymentInput,
  type SupplierPaymentMethod,
  type SupplierStatementLine,
} from '@dip-ledger/contracts';

export interface InvoiceForm {
  invoiceNo: string;
  invoiceDate: string;
  receiptIds: string[];
  note: string;
}

export function invoiceInputOf(form: InvoiceForm, id: string): SupplierInvoiceInput {
  if (!form.invoiceNo.trim()) throw new Error('Give the invoice number.');
  if (form.receiptIds.length === 0) throw new Error('Tick the goods received this invoice is for.');
  return supplierInvoiceInput.parse({
    id,
    invoiceNo: form.invoiceNo.trim(),
    invoiceDate: form.invoiceDate,
    receiptIds: form.receiptIds,
    note: form.note.trim() || null,
  });
}

export interface PaymentForm {
  paidOn: string;
  method: SupplierPaymentMethod;
  reference: string;
  note: string;
  /** Naira as typed, by invoice id; a blank is nothing on that invoice. */
  amounts: Record<string, string>;
}

/** The payment as typed, each part checked against what its invoice still owes. */
export function paymentInputOf(
  form: PaymentForm,
  open: readonly SupplierInvoiceRow[],
  id: string,
): SupplierPaymentInput {
  const allocations: { invoiceId: string; amountKobo: string }[] = [];
  for (const invoice of open) {
    const typed = form.amounts[invoice.id]?.trim() ?? '';
    if (!typed) continue;
    const kobo = parseNaira(typed);
    if (kobo === null || kobo < 0n)
      throw new Error(`The amount for invoice ${invoice.invoiceNo} is not an amount of naira.`);
    if (kobo === 0n) continue;
    if (kobo > BigInt(invoice.outstandingKobo))
      throw new Error(
        `Invoice ${invoice.invoiceNo} has only ₦${formatNaira(BigInt(invoice.outstandingKobo))} still to pay.`,
      );
    allocations.push({ invoiceId: invoice.id, amountKobo: kobo.toString() });
  }
  if (allocations.length === 0) throw new Error('Type what is paid on at least one invoice.');
  return supplierPaymentInput.parse({
    id,
    paidOn: form.paidOn,
    method: form.method,
    reference: form.reference.trim() || null,
    note: form.note.trim() || null,
    allocations,
  });
}

/** The total of a payment as typed so far, in kobo; amounts not yet readable count as nothing. */
export function paymentTotalKobo(amounts: Record<string, string>): bigint {
  return Object.values(amounts).reduce((sum, text) => {
    const kobo = text.trim() ? parseNaira(text.trim()) : null;
    return kobo !== null && kobo > 0n ? sum + kobo : sum;
  }, 0n);
}

/** Every invoice still owed, oldest due first, its full outstanding amount filled in. */
export function payInFull(open: readonly SupplierInvoiceRow[]): Record<string, string> {
  return Object.fromEntries(
    open.map((invoice) => [invoice.id, formatNaira(BigInt(invoice.outstandingKobo))]),
  );
}

export const PAYMENT_METHOD_LABEL: Record<SupplierPaymentMethod, string> = {
  bank: 'Bank deposit',
  transfer: 'Bank transfer',
  cash: 'Cash',
};

export const STATEMENT_KIND_LABEL: Record<SupplierStatementLine['kind'], string> = {
  invoice: 'Invoice',
  invoice_void: 'Invoice voided',
  payment: 'Payment',
  payment_reversal: 'Payment reversed',
};

const shortDay = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

/** A date (YYYY-MM-DD) as "22 Dec 2026". */
export function formatShortDay(day: string): string {
  return shortDay.format(new Date(`${day}T00:00:00Z`));
}

/** How late an invoice is, in words. */
export function overdueText(invoice: SupplierInvoiceRow): string {
  if (invoice.voidedAt) return 'Voided';
  if (BigInt(invoice.outstandingKobo) === 0n) return 'Paid';
  if (invoice.daysOverdue <= 0)
    return invoice.daysOverdue === 0 ? 'Due today' : `Due in ${-invoice.daysOverdue} days`;
  return invoice.daysOverdue === 1 ? '1 day overdue' : `${invoice.daysOverdue} days overdue`;
}
