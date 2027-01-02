import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type {
  ReceiptToInvoice,
  SupplierAgeingRow,
  SupplierBalanceRow,
  SupplierInvoiceRow,
  SupplierPaymentRow,
  SupplierStatement,
} from '@dip-ledger/contracts';
import {
  ChargeLines,
  RecordInvoiceCard,
  RecordPaymentCard,
  SupplierBalancesTable,
  SupplierStatementCard,
} from '../components/supplier-money';
import {
  formatShortDay,
  invoiceInputOf,
  invoiceTotalKobo,
  overdueText,
  payInFull,
  paymentInputOf,
  paymentTotalKobo,
  type PaymentForm,
} from '../lib/supplier-money';
import { stockApi } from '../lib/stock-api';

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SUPPLIER = uuid(1);
const RECEIPT = uuid(20);
const INVOICE = uuid(30);
const INVOICE_2 = uuid(31);
const PAYMENT = uuid(40);

const ageing = (more: Partial<SupplierAgeingRow> = {}): SupplierAgeingRow => ({
  not_due: '0',
  days_1_30: '0',
  days_31_60: '0',
  days_61_90: '0',
  over_90: '0',
  ...more,
});
const invoice = (more: Partial<SupplierInvoiceRow> = {}): SupplierInvoiceRow => ({
  id: INVOICE,
  supplierId: SUPPLIER,
  invoiceNo: 'INV-881',
  invoiceDate: '2026-12-01',
  dueOn: '2026-12-15',
  amountKobo: '5000000',
  paidKobo: '2000000',
  outstandingKobo: '3000000',
  daysOverdue: 15,
  bucket: 'days_1_30',
  note: null,
  createdAt: '2026-12-01T10:00:00Z',
  createdByName: 'Ada',
  voidedAt: null,
  voidedByName: null,
  voidReason: null,
  receipts: [
    {
      id: RECEIPT,
      stationName: 'Ikeja',
      receivedAt: '2026-12-01T09:00:00Z',
      amountKobo: '5000000',
    },
  ],
  charges: [],
  ...more,
});
const payment = (more: Partial<SupplierPaymentRow> = {}): SupplierPaymentRow => ({
  id: PAYMENT,
  supplierId: SUPPLIER,
  paidOn: '2026-12-10',
  method: 'transfer',
  amountKobo: '2000000',
  reference: 'GTB-7781',
  note: null,
  createdAt: '2026-12-10T11:00:00Z',
  createdByName: 'Ada',
  reversedAt: null,
  reversedByName: null,
  reverseReason: null,
  allocations: [{ invoiceId: INVOICE, invoiceNo: 'INV-881', amountKobo: '2000000' }],
  ...more,
});
const statement = (more: Partial<SupplierStatement> = {}): SupplierStatement => ({
  supplierId: SUPPLIER,
  supplierName: 'Mama Cass Drinks',
  paymentTermsDays: 14,
  today: '2026-12-30',
  balanceKobo: '3000000',
  ageing: ageing({ days_1_30: '3000000' }),
  invoices: [invoice()],
  payments: [payment()],
  lines: [
    {
      on: '2026-12-01',
      kind: 'invoice',
      reference: 'INV-881',
      debitKobo: '5000000',
      creditKobo: '0',
      balanceKobo: '5000000',
    },
    {
      on: '2026-12-10',
      kind: 'payment',
      reference: 'GTB-7781',
      debitKobo: '0',
      creditKobo: '2000000',
      balanceKobo: '3000000',
    },
  ],
  ...more,
});
const receipt = (more: Partial<ReceiptToInvoice> = {}): ReceiptToInvoice => ({
  id: uuid(21),
  stationId: uuid(2),
  stationName: 'Ikeja',
  receivedAt: '2026-12-28T09:00:00Z',
  tradingDay: '2026-12-28',
  supplierInvoiceNo: 'INV-900',
  orderNumber: 'PO-0007',
  valueKobo: '1250050',
  ...more,
});
const yes = async () => true;
const form = (more: Partial<PaymentForm> = {}): PaymentForm => ({
  paidOn: '2026-12-30',
  method: 'transfer',
  reference: ' GTB-9 ',
  note: '',
  amounts: {},
  ...more,
});

describe('the supplier invoice and payment forms', () => {
  it('INV-12 an invoice needs its number and at least one delivery, and keeps the note blank as null', () => {
    expect(() =>
      invoiceInputOf(
        { invoiceNo: ' ', invoiceDate: '2026-12-30', receiptIds: [RECEIPT], note: '', charges: [] },
        uuid(9),
      ),
    ).toThrow('Give the invoice number.');
    expect(() =>
      invoiceInputOf(
        { invoiceNo: 'A1', invoiceDate: '2026-12-30', receiptIds: [], note: '', charges: [] },
        uuid(9),
      ),
    ).toThrow('Tick the goods received this invoice is for.');
    expect(
      invoiceInputOf(
        {
          invoiceNo: ' A1 ',
          invoiceDate: '2026-12-30',
          receiptIds: [RECEIPT],
          note: ' ',
          charges: [],
        },
        uuid(9),
      ),
    ).toEqual({
      id: uuid(9),
      invoiceNo: 'A1',
      invoiceDate: '2026-12-30',
      receiptIds: [RECEIPT],
      charges: [],
      note: null,
    });
  });

  it('INV-12 a payment is split over the invoices typed, in kobo, and never more than an invoice still owes', () => {
    const open = [
      invoice(),
      invoice({ id: INVOICE_2, invoiceNo: 'INV-882', outstandingKobo: '100000' }),
    ];
    expect(
      paymentInputOf(
        form({ amounts: { [INVOICE]: '12,500.50', [INVOICE_2]: '0' } }),
        open,
        uuid(9),
      ),
    ).toEqual({
      id: uuid(9),
      paidOn: '2026-12-30',
      method: 'transfer',
      reference: 'GTB-9',
      note: null,
      allocations: [{ invoiceId: INVOICE, amountKobo: '1250050' }],
    });
    expect(() =>
      paymentInputOf(form({ amounts: { [INVOICE_2]: '1000.01' } }), open, uuid(9)),
    ).toThrow('Invoice INV-882 has only ₦1,000.00 still to pay.');
    expect(() => paymentInputOf(form({ amounts: { [INVOICE]: '12.345' } }), open, uuid(9))).toThrow(
      'not an amount of naira',
    );
    expect(() => paymentInputOf(form({ amounts: { [INVOICE]: ' ' } }), open, uuid(9))).toThrow(
      'Type what is paid on at least one invoice.',
    );
  });

  it('INV-12 Pay everything owed fills each invoice with what it still owes, and the total adds what is typed', () => {
    const open = [invoice(), invoice({ id: INVOICE_2, outstandingKobo: '100000' })];
    const amounts = payInFull(open);
    expect(amounts).toEqual({ [INVOICE]: '30,000.00', [INVOICE_2]: '1,000.00' });
    expect(paymentTotalKobo(amounts)).toBe(3100000n);
    expect(paymentTotalKobo({ a: '10', b: 'ten', c: '' })).toBe(1000n);
    expect(paymentInputOf(form({ amounts }), open, uuid(9)).allocations).toHaveLength(2);
  });

  it('INV-12 an invoice says whether it is paid, voided, due or how many days overdue', () => {
    expect(overdueText(invoice())).toBe('15 days overdue');
    expect(overdueText(invoice({ daysOverdue: 1 }))).toBe('1 day overdue');
    expect(overdueText(invoice({ daysOverdue: 0 }))).toBe('Due today');
    expect(overdueText(invoice({ daysOverdue: -3 }))).toBe('Due in 3 days');
    expect(overdueText(invoice({ outstandingKobo: '0' }))).toBe('Paid');
    expect(overdueText(invoice({ voidedAt: '2026-12-20T10:00:00Z', outstandingKobo: '0' }))).toBe(
      'Voided',
    );
    expect(formatShortDay('2026-12-22')).toBe('22 Dec 2026');
  });
});

describe('the supplier money screens', () => {
  it('INV-12 INV-S6 every supplier shows what is owed, overdue and over 90 days, with a total', () => {
    const rows: SupplierBalanceRow[] = [
      {
        supplierId: SUPPLIER,
        supplierName: 'Mama Cass Drinks',
        balanceKobo: '3000000',
        overdueKobo: '3000000',
        oldestDueOn: '2026-12-15',
        ageing: ageing({ days_1_30: '3000000' }),
      },
      {
        supplierId: uuid(2),
        supplierName: 'Eko Snacks',
        balanceKobo: '500000',
        overdueKobo: '0',
        oldestDueOn: '2027-01-10',
        ageing: ageing({ not_due: '500000' }),
      },
    ];
    const html = renderToStaticMarkup(
      <SupplierBalancesTable rows={rows} openId={null} onOpen={() => undefined} />,
    );
    expect(html).toContain('Mama Cass Drinks');
    expect(html).toContain('₦30,000.00');
    expect(html).toContain('15 Dec 2026');
    expect(html).toContain('₦35,000.00');
    expect(html).toContain('Statement');
    const none = renderToStaticMarkup(
      <SupplierBalancesTable rows={[]} openId={null} onOpen={() => undefined} />,
    );
    expect(none).toContain('once an invoice of theirs is recorded');
  });

  it('INV-12 a statement shows the ageing, the invoices, the payments and the running balance', () => {
    const html = renderToStaticMarkup(
      <SupplierStatementCard
        statement={statement()}
        onVoid={yes}
        onReverse={yes}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain('Mama Cass Drinks: ₦30,000.00 owed');
    expect(html).toContain('Payment terms 14 days');
    expect(html).toContain('1–30 days');
    expect(html).toContain('INV-881');
    expect(html).toContain('15 days overdue');
    expect(html).toContain('GTB-7781');
    expect(html).toContain('Bank transfer');
    expect(html).toContain('Void…');
    expect(html).toContain('Reverse…');
    expect(html).toContain('₦50,000.00');
    expect(html).toContain('reverse its payments first');
  });

  it('INV-12 a voided invoice and a reversed payment show their reasons and cannot be corrected again', () => {
    const html = renderToStaticMarkup(
      <SupplierStatementCard
        statement={statement({
          invoices: [
            invoice({
              voidedAt: '2026-12-20T10:00:00Z',
              voidReason: 'Wrong prices',
              outstandingKobo: '0',
            }),
          ],
          payments: [payment({ reversedAt: '2026-12-20T09:00:00Z', reverseReason: 'Bounced' })],
        })}
        onVoid={yes}
        onReverse={yes}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain('Wrong prices');
    expect(html).toContain('Reversed: Bounced');
    expect(html).not.toContain('Void…');
    expect(html).not.toContain('Reverse…');
  });

  it('INV-12 an invoice is recorded from goods received not on an invoice yet, at their received value', () => {
    const html = renderToStaticMarkup(
      <RecordInvoiceCard
        supplierName="Mama Cass Drinks"
        today="2026-12-30"
        receipts={[receipt()]}
        onSave={yes}
        newId={() => uuid(9)}
      />,
    );
    expect(html).toContain('Record an invoice from Mama Cass Drinks');
    expect(html).toContain('PO-0007');
    expect(html).toContain('INV-900');
    expect(html).toContain('₦12,500.50');
    expect(html).toContain('Amount: ₦0.00');
    expect(html).toContain('max="2026-12-30"');
    const none = renderToStaticMarkup(
      <RecordInvoiceCard
        supplierName="Mama Cass Drinks"
        today="2026-12-30"
        receipts={[]}
        onSave={yes}
        newId={() => uuid(9)}
      />,
    );
    expect(none).toContain('Every delivery from this supplier is on an invoice.');
    expect(none).not.toContain('Record the invoice');
  });

  it('INV-12 a charge or discount is a line of its own with a note, and the page says the stock’s cost stays', () => {
    const charges = [
      { kind: 'delivery', amount: '500', note: 'Van from Mushin' },
      { kind: 'discount', amount: '1,000.50', note: '10 cartons' },
    ] as const;
    const html = renderToStaticMarkup(<ChargeLines charges={charges} onChange={() => undefined} />);
    expect(html).toContain('Delivery charge</legend>');
    expect(html).toContain('Amount taken off (₦)');
    expect(html).toContain('They do not change the cost of the stock or the margin.');

    expect(invoiceTotalKobo([1_250_050n], charges)).toBe(1_200_000n);
    expect(invoiceTotalKobo([100n], charges)).toBeNull();
    const typed = (more: object) =>
      invoiceInputOf(
        {
          invoiceNo: 'A',
          invoiceDate: '2026-12-30',
          receiptIds: [RECEIPT],
          note: '',
          charges: [{ kind: 'discount', amount: '5', note: 'Rebate', ...more }],
        },
        uuid(9),
      );
    expect(typed({}).charges).toEqual([{ kind: 'discount', amountKobo: '500', note: 'Rebate' }]);
    expect(() => typed({ amount: '0' })).toThrow('Type the discount as an amount of naira above');
    expect(() => typed({ amount: '-5' })).toThrow('Type the discount as an amount of naira above');
    expect(() => typed({ note: ' ' })).toThrow('Say what the discount is for.');
  });

  it('INV-12 the statement lists what an invoice has besides its goods, a discount with its minus', () => {
    const html = renderToStaticMarkup(
      <SupplierStatementCard
        statement={statement({
          invoices: [
            invoice({
              charges: [
                { kind: 'delivery', amountKobo: '50000', note: 'Van' },
                { kind: 'discount', amountKobo: '15000', note: '10 cartons' },
              ],
            }),
          ],
        })}
        onVoid={yes}
        onReverse={yes}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain('Delivery charge ₦500.00: Van');
    expect(html).toContain('Discount −₦150.00: 10 cartons');
  });

  it('INV-12 a payment is typed per invoice still owed; cash here does not touch a till', () => {
    const html = renderToStaticMarkup(
      <RecordPaymentCard
        supplierName="Mama Cass Drinks"
        today="2026-12-30"
        open={[invoice()]}
        onSave={yes}
        newId={() => uuid(9)}
      />,
    );
    expect(html).toContain('Record a payment to Mama Cass Drinks');
    expect(html).toContain('does not touch a shift or a till');
    expect(html).toContain('Pay now on invoice INV-881');
    expect(html).toContain('Pay everything owed');
    expect(html).toContain('Bank deposit');
    expect(html).toContain('Total: ₦0.00');
    const none = renderToStaticMarkup(
      <RecordPaymentCard
        supplierName="Mama Cass Drinks"
        today="2026-12-30"
        open={[]}
        onSave={yes}
        newId={() => uuid(9)}
      />,
    );
    expect(none).toContain('Nothing is owed to this supplier.');
    expect(none).not.toContain('Record the payment');
  });
});

describe('the supplier money reaches the API', () => {
  it('INV-12 balances, the statement, invoices, payments, voids and reversals go to their routes', async () => {
    const calls: string[] = [];
    const json = async <T,>(method: string, path: string, body?: unknown) => {
      calls.push(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ''}`);
      return [] as T;
    };
    const api = stockApi(json, async () => new Response());
    await api.supplierBalances();
    await api.supplierStatement(SUPPLIER);
    await api.receiptsToInvoice(SUPPLIER);
    await api.voidSupplierInvoice(INVOICE, 'Wrong prices');
    await api.reverseSupplierPayment(PAYMENT, 'Bounced');
    expect(calls).toEqual([
      'GET /mart/supplier-balances',
      `GET /mart/suppliers/${SUPPLIER}/statement`,
      `GET /mart/suppliers/${SUPPLIER}/receipts-to-invoice`,
      `POST /mart/supplier-invoices/${INVOICE}/void {"reason":"Wrong prices"}`,
      `POST /mart/supplier-payments/${PAYMENT}/reverse {"reason":"Bounced"}`,
    ]);
  });
});
