// INV-12: supplier invoices from goods received, payments split over them, the statement with its running
// balance, ageing, and every supplier's balance. All with supplier.manage; append-only, corrections reverse.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type {
  GoodsReceiptRow,
  ReceiptToInvoice,
  SupplierBalanceRow,
  SupplierStatement,
} from '@dip-ledger/contracts';
import { addDays, tradingDayOf } from '@dip-ledger/domain';
import { signIn } from '../support/world.js';
import { read, rows, tillWorld, type ApiClient } from './till-world.js';

const t = tillWorld();
const today = () => tradingDayOf(new Date(), '06:00');

async function made<T>(as: ApiClient, path: string, body: object): Promise<T> {
  const response = await as.post(path, body);
  if (response.status !== 201 && response.status !== 200)
    throw new Error(`${response.status} ${await response.text()}`);
  return read<T>(response);
}

async function newSupplier(paymentTermsDays = 30) {
  return made<{ id: string; name: string }>(t.owner, '/mart/suppliers', {
    name: `Dangote ${randomUUID().slice(0, 6)}`,
    contactName: '',
    phone: '',
    email: null,
    address: '',
    paymentTermsDays,
    bankName: '',
    bankAccountNumber: '',
    bankAccountName: '',
  });
}

/** Goods in stock from the supplier: quantity in thousandths at a price in kobo a piece. */
async function received(supplierId: string, quantityMilli: string, unitCostKobo: string) {
  const receipt = await made<GoodsReceiptRow>(t.owner, '/mart/goods-receipts', {
    stationId: t.world.stationId,
    supplierId,
    orderId: null,
    supplierInvoiceNo: '',
    note: '',
    lines: [
      {
        orderLineId: null,
        productId: t.water,
        unitId: null,
        batchNo: '',
        expiresOn: null,
        quantityMilli,
        unitCostKobo,
      },
    ],
  });
  expect(receipt.status).toBe('posted');
  return receipt.id;
}

const invoiceBody = (receiptIds: string[], invoiceNo: string, invoiceDate = today()) => ({
  id: randomUUID(),
  invoiceNo,
  invoiceDate,
  receiptIds,
  note: null,
});

const paymentBody = (
  allocations: { invoiceId: string; amountKobo: string }[],
  paidOn = today(),
) => ({
  id: randomUUID(),
  paidOn,
  method: 'transfer',
  reference: 'TRF-001',
  note: null,
  allocations,
});

const statementOf = async (supplierId: string, as: ApiClient = t.owner) =>
  read<SupplierStatement>(await as.get(`/mart/suppliers/${supplierId}/statement`));
const code = async (response: Response) => ({
  status: response.status,
  code: ((await response.json()) as { code?: string }).code,
});

describe('supplier invoices (INV-12)', () => {
  it('INV-12 records an invoice from goods received, worth their value, due after the supplier’s terms', async () => {
    const supplier = await newSupplier(30);
    // 12 bottles at ₦200 and 5 at ₦150.50: ₦2,400 and ₦752.50.
    const first = await received(supplier.id, '12000', '20000');
    const second = await received(supplier.id, '5000', '15050');
    const open = await read<ReceiptToInvoice[]>(
      await t.owner.get(`/mart/suppliers/${supplier.id}/receipts-to-invoice`),
    );
    expect(open.map((row) => [row.id, row.valueKobo])).toEqual([
      [first, '240000'],
      [second, '75250'],
    ]);

    const day = addDays(today(), -3);
    const statement = await made<SupplierStatement>(
      t.owner,
      `/mart/suppliers/${supplier.id}/invoices`,
      invoiceBody([first, second], 'DG/2026/118', day),
    );
    expect(statement.balanceKobo).toBe('315250');
    expect(statement.invoices).toHaveLength(1);
    expect(statement.invoices[0]).toMatchObject({
      invoiceNo: 'DG/2026/118',
      invoiceDate: day,
      dueOn: addDays(day, 30),
      amountKobo: '315250',
      paidKobo: '0',
      outstandingKobo: '315250',
      bucket: 'not_due',
    });
    expect(statement.invoices[0]!.receipts.map((row) => row.amountKobo)).toEqual([
      '240000',
      '75250',
    ]);
    expect(statement.ageing.not_due).toBe('315250');
    expect(statement.lines).toEqual([
      {
        on: day,
        kind: 'invoice',
        reference: 'DG/2026/118',
        debitKobo: '315250',
        creditKobo: '0',
        balanceKobo: '315250',
      },
    ]);
    expect(
      await read<ReceiptToInvoice[]>(
        await t.owner.get(`/mart/suppliers/${supplier.id}/receipts-to-invoice`),
      ),
    ).toEqual([]);
    const audit = await rows<{ after: { amountKobo: string } }>(
      `SELECT after FROM audit_log WHERE tenant_id = $1 AND action = 'supplier_invoice.record'
        AND entity_id = $2`,
      [t.world.tenantId, statement.invoices[0]!.id],
    );
    expect(audit[0]?.after.amountKobo).toBe('315250');
  });

  it('INV-12 an invoice is its receipts with a delivery charge, another charge and a discount; the balance uses it all', async () => {
    const supplier = await newSupplier(30);
    const receipt = await received(supplier.id, '12000', '20000'); // ₦2,400
    const stock = () =>
      rows(
        `SELECT p.* FROM stock_entry_positions p JOIN stock_ledger g ON g.id = p.entry_id
          WHERE p.tenant_id = $1 ORDER BY p.entry_id`,
        [t.world.tenantId],
      );
    const before = await stock();
    const path = `/mart/suppliers/${supplier.id}/invoices`;
    const charge = (kind: string, amountKobo: string, note: string) => ({ kind, amountKobo, note });
    const body = (charges: object[]) => ({ ...invoiceBody([receipt], 'C-1'), charges });

    // Never below zero, and every line says what it is for.
    expect(await code(await t.owner.post(path, body([charge('discount', '240001', 'Too much')])))) //
      .toEqual({ status: 409, code: 'INVOICE_BELOW_ZERO' });
    for (const wrong of [
      charge('delivery', '5000', ' '),
      charge('delivery', '0', 'Van'),
      charge('delivery', '-5000', 'Van'),
      charge('tax', '5000', 'VAT'),
    ])
      expect((await t.owner.post(path, body([wrong]))).status).toBe(400);

    const charges = [
      charge('delivery', '50000', 'Van from Mushin'),
      charge('discount', '15000', '10 cartons'),
      charge('other', '1250', 'Crate deposit'),
    ];
    const recorded = body(charges);
    const statement = await made<SupplierStatement>(t.owner, path, recorded);
    expect(statement.balanceKobo).toBe('276250');
    expect(statement.invoices[0]).toMatchObject({
      amountKobo: '276250',
      outstandingKobo: '276250',
      receipts: [{ amountKobo: '240000' }],
      charges,
    });
    expect(statement.lines[0]).toMatchObject({ debitKobo: '276250', balanceKobo: '276250' });
    const balances = await read<SupplierBalanceRow[]>(await t.owner.get('/mart/supplier-balances'));
    expect(balances.find((row) => row.supplierId === supplier.id)?.balanceKobo).toBe('276250');
    const [audit] = await rows<{ after: object }>(
      'SELECT after FROM audit_log WHERE tenant_id = $1 AND entity_id = $2',
      [t.world.tenantId, recorded.id],
    );
    expect(audit!.after).toMatchObject({ amountKobo: '276250', charges });
    // What the goods cost, and so the margin, stays.
    expect(await stock()).toEqual(before);

    // All of it can be paid, and not a kobo more.
    const pay = (amountKobo: string) => paymentBody([{ invoiceId: recorded.id, amountKobo }]);
    expect(
      (await t.owner.post(`/mart/suppliers/${supplier.id}/payments`, pay('276251'))).status,
    ).toBe(409);
    const paid = await made<SupplierStatement>(
      t.owner,
      `/mart/suppliers/${supplier.id}/payments`,
      pay('276250'),
    );
    expect(paid.balanceKobo).toBe('0');
  });

  it('INV-12 a discount of everything leaves an invoice of ₦0 that owes nothing, and a void takes it all back', async () => {
    const supplier = await newSupplier();
    const receipt = await received(supplier.id, '1000', '30000');
    const input = {
      ...invoiceBody([receipt], 'FREE-1'),
      charges: [{ kind: 'discount', amountKobo: '30000', note: 'Free goods' }],
    };
    const statement = await made<SupplierStatement>(
      t.owner,
      `/mart/suppliers/${supplier.id}/invoices`,
      input,
    );
    expect(statement).toMatchObject({ balanceKobo: '0', invoices: [{ outstandingKobo: '0' }] });
    const voided = await t.owner.post(`/mart/supplier-invoices/${input.id}/void`, {
      reason: 'Not free',
    });
    expect(voided.ok).toBe(true);
    const again = await made<SupplierStatement>(
      t.owner,
      `/mart/suppliers/${supplier.id}/invoices`,
      {
        ...invoiceBody([receipt], 'FREE-2'),
        charges: [{ kind: 'delivery', amountKobo: '5000', note: 'Van' }],
      },
    );
    expect(again.balanceKobo).toBe('35000');
  });

  it('INV-12 refuses a receipt already invoiced, another supplier’s, a used number and a date ahead; a repeat is the same invoice', async () => {
    const supplier = await newSupplier();
    const other = await newSupplier();
    const receipt = await received(supplier.id, '1000', '20000');
    const theirs = await received(other.id, '1000', '20000');
    const body = invoiceBody([receipt], 'A-1');
    await made(t.owner, `/mart/suppliers/${supplier.id}/invoices`, body);
    // The same request again (a double click, a retry) gives the same invoice, not a second one.
    const again = await made<SupplierStatement>(
      t.owner,
      `/mart/suppliers/${supplier.id}/invoices`,
      body,
    );
    expect(again.invoices).toHaveLength(1);

    const second = await received(supplier.id, '1000', '20000');
    const post = (input: object) => t.owner.post(`/mart/suppliers/${supplier.id}/invoices`, input);
    expect(await code(await post(invoiceBody([receipt], 'A-2')))).toEqual({
      status: 409,
      code: 'RECEIPT_NOT_INVOICEABLE',
    });
    expect(await code(await post(invoiceBody([theirs], 'A-3')))).toEqual({
      status: 409,
      code: 'RECEIPT_NOT_INVOICEABLE',
    });
    expect(await code(await post(invoiceBody([second], 'a-1')))).toEqual({
      status: 409,
      code: 'INVOICE_NUMBER_USED',
    });
    expect(await code(await post(invoiceBody([second], 'A-4', addDays(today(), 1))))).toEqual({
      status: 409,
      code: 'INVOICE_DATE_AHEAD',
    });
    expect((await post({ ...invoiceBody([second], ''), invoiceNo: '' })).status).toBe(400);
  });

  it('INV-12 splits a payment over invoices, never more than each owes; a reversed payment is owed again', async () => {
    const supplier = await newSupplier(30);
    const first = await received(supplier.id, '10000', '20000'); // ₦2,000
    const second = await received(supplier.id, '5000', '20000'); // ₦1,000
    await made(
      t.owner,
      `/mart/suppliers/${supplier.id}/invoices`,
      invoiceBody([first], 'P-1', addDays(today(), -2)),
    );
    const both = await made<SupplierStatement>(
      t.owner,
      `/mart/suppliers/${supplier.id}/invoices`,
      invoiceBody([second], 'P-2', addDays(today(), -1)),
    );
    const [p1, p2] = both.invoices;

    const pay = (allocations: { invoiceId: string; amountKobo: string }[], paidOn?: string) =>
      t.owner.post(`/mart/suppliers/${supplier.id}/payments`, paymentBody(allocations, paidOn));
    expect(await code(await pay([{ invoiceId: p2!.id, amountKobo: '100001' }]))).toEqual({
      status: 409,
      code: 'PAYMENT_MORE_THAN_OWED',
    });
    expect(
      await code(await pay([{ invoiceId: p2!.id, amountKobo: '100' }], addDays(today(), 1))),
    ).toEqual({ status: 409, code: 'PAYMENT_DATE_AHEAD' });

    const paid = await read<SupplierStatement>(
      await pay([
        { invoiceId: p1!.id, amountKobo: '200000' },
        { invoiceId: p2!.id, amountKobo: '40000' },
      ]),
    );
    expect(paid.balanceKobo).toBe('60000');
    expect(paid.invoices.map((row) => [row.invoiceNo, row.paidKobo, row.outstandingKobo])).toEqual([
      ['P-1', '200000', '0'],
      ['P-2', '40000', '60000'],
    ]);
    expect(paid.payments).toHaveLength(1);
    expect(paid.payments[0]).toMatchObject({ method: 'transfer', amountKobo: '240000' });
    expect(paid.lines.map((line) => [line.kind, line.balanceKobo])).toEqual([
      ['invoice', '200000'],
      ['invoice', '300000'],
      ['payment', '60000'],
    ]);
    // P-1 is paid in full: nothing more goes on it.
    expect(await code(await pay([{ invoiceId: p1!.id, amountKobo: '1' }]))).toEqual({
      status: 409,
      code: 'PAYMENT_MORE_THAN_OWED',
    });

    const paymentId = paid.payments[0]!.id;
    expect(
      (await t.owner.post(`/mart/supplier-payments/${paymentId}/reverse`, { reason: '' })).status,
    ).toBe(400);
    const reversed = await made<SupplierStatement>(
      t.owner,
      `/mart/supplier-payments/${paymentId}/reverse`,
      { reason: 'Paid to the wrong account' },
    );
    expect(reversed.balanceKobo).toBe('300000');
    expect(reversed.invoices.map((row) => row.outstandingKobo)).toEqual(['200000', '100000']);
    expect(reversed.payments[0]).toMatchObject({ reverseReason: 'Paid to the wrong account' });
    expect(reversed.lines.at(-1)).toMatchObject({
      kind: 'payment_reversal',
      debitKobo: '240000',
      balanceKobo: '300000',
    });
    expect(
      await code(
        await t.owner.post(`/mart/supplier-payments/${paymentId}/reverse`, { reason: 'Again' }),
      ),
    ).toEqual({ status: 409, code: 'PAYMENT_REVERSED' });
  });

  it('INV-12 a payment is by bank, in cash or by transfer, and the statement says which', async () => {
    const supplier = await newSupplier(30);
    const receipt = await received(supplier.id, '10000', '20000'); // ₦2,000
    const { invoices } = await made<SupplierStatement>(
      t.owner,
      `/mart/suppliers/${supplier.id}/invoices`,
      invoiceBody([receipt], 'M-1'),
    );
    const pay = (method: string, amountKobo: string) =>
      t.owner.post(`/mart/suppliers/${supplier.id}/payments`, {
        ...paymentBody([{ invoiceId: invoices[0]!.id, amountKobo }]),
        method,
      });
    for (const [method, amountKobo] of [
      ['bank', '50000'],
      ['cash', '30000'],
      ['transfer', '20000'],
    ] as const)
      expect((await pay(method, amountKobo)).status).toBeLessThan(300);
    expect((await pay('cheque', '10000')).status).toBe(400);
    const statement = await statementOf(supplier.id);
    expect(statement.balanceKobo).toBe('100000');
    expect(
      statement.payments.map((payment) => `${payment.method} ${payment.amountKobo}`).sort(),
    ).toEqual(['bank 50000', 'cash 30000', 'transfer 20000']);
  });

  it('INV-12 a receipt on an invoice is reversed only after its payments are reversed and the invoice voided', async () => {
    const supplier = await newSupplier();
    const receipt = await received(supplier.id, '3000', '20000');
    const invoiced = await made<SupplierStatement>(
      t.owner,
      `/mart/suppliers/${supplier.id}/invoices`,
      invoiceBody([receipt], 'W-1'),
    );
    const invoiceId = invoiced.invoices[0]!.id;
    const paid = await made<SupplierStatement>(
      t.owner,
      `/mart/suppliers/${supplier.id}/payments`,
      paymentBody([{ invoiceId, amountKobo: '10000' }]),
    );

    const reverseReceipt = () =>
      t.owner.post(`/mart/goods-receipts/${receipt}/reverse`, { reason: 'Wrong supplier' });
    expect(await code(await reverseReceipt())).toEqual({ status: 409, code: 'RECEIPT_INVOICED' });
    const voidInvoice = () =>
      t.owner.post(`/mart/supplier-invoices/${invoiceId}/void`, { reason: 'Wrong supplier' });
    expect(await code(await voidInvoice())).toEqual({ status: 409, code: 'INVOICE_PAID' });

    await made(t.owner, `/mart/supplier-payments/${paid.payments[0]!.id}/reverse`, {
      reason: 'Wrong supplier',
    });
    const voided = await read<SupplierStatement>(await voidInvoice());
    expect(voided.balanceKobo).toBe('0');
    expect(voided.invoices[0]).toMatchObject({
      outstandingKobo: '0',
      voidReason: 'Wrong supplier',
    });
    expect(voided.lines.map((line) => [line.kind, line.balanceKobo])).toEqual([
      ['invoice', '60000'],
      ['payment', '50000'],
      ['payment_reversal', '60000'],
      ['invoice_void', '0'],
    ]);
    expect(await code(await voidInvoice())).toEqual({ status: 409, code: 'INVOICE_VOIDED' });
    // A voided invoice's number may be used again, and its receipts are free for a right invoice.
    expect(
      (
        await read<ReceiptToInvoice[]>(
          await t.owner.get(`/mart/suppliers/${supplier.id}/receipts-to-invoice`),
        )
      ).map((row) => row.id),
    ).toEqual([receipt]);
    // The owner received these goods, so the station manager reverses them (INV-04, own receipt).
    const manager = await signIn(t.baseUrl, t.world.manager.email, t.world.tenantId);
    const back = await manager.post(`/mart/goods-receipts/${receipt}/reverse`, {
      reason: 'Wrong supplier',
    });
    expect([200, 201]).toContain(back.status);
  });

  it('INV-12 ages what is owed from the due date, and lists every supplier’s balance and overdue amount', async () => {
    const supplier = await newSupplier(30);
    const old = await received(supplier.id, '1000', '50000'); // ₦500
    const recent = await received(supplier.id, '1000', '30000'); // ₦300
    // Dated 45 days ago on 30-day terms: due 15 days ago. Dated today: not due.
    await made(
      t.owner,
      `/mart/suppliers/${supplier.id}/invoices`,
      invoiceBody([old], 'G-1', addDays(today(), -45)),
    );
    const statement = await made<SupplierStatement>(
      t.owner,
      `/mart/suppliers/${supplier.id}/invoices`,
      invoiceBody([recent], 'G-2'),
    );
    expect(statement.invoices.map((row) => [row.invoiceNo, row.daysOverdue, row.bucket])).toEqual([
      ['G-1', 15, 'days_1_30'],
      ['G-2', -30, 'not_due'],
    ]);
    expect(statement.ageing).toEqual({
      not_due: '30000',
      days_1_30: '50000',
      days_31_60: '0',
      days_61_90: '0',
      over_90: '0',
    });

    const balances = await read<SupplierBalanceRow[]>(await t.owner.get('/mart/supplier-balances'));
    expect(balances.find((row) => row.supplierId === supplier.id)).toMatchObject({
      balanceKobo: '80000',
      overdueKobo: '50000',
      oldestDueOn: addDays(today(), -15),
    });
  });

  it('INV-12 supplier money needs supplier.manage: a station manager is refused', async () => {
    const supplier = await newSupplier();
    const manager = await signIn(t.baseUrl, t.world.manager.email, t.world.tenantId);
    expect((await manager.get(`/mart/suppliers/${supplier.id}/statement`)).status).toBe(403);
    expect((await manager.get('/mart/supplier-balances')).status).toBe(403);
    expect((await manager.get(`/mart/suppliers/${supplier.id}/receipts-to-invoice`)).status).toBe(
      403,
    );
    const receipt = await received(supplier.id, '1000', '20000');
    expect(
      (await manager.post(`/mart/suppliers/${supplier.id}/invoices`, invoiceBody([receipt], 'M-1')))
        .status,
    ).toBe(403);
    expect(await statementOf(supplier.id)).toMatchObject({ balanceKobo: '0', invoices: [] });
  });
});
