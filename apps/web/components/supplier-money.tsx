'use client';

// INV-12: what is owed to suppliers. Every supplier's balance and ageing; one supplier's statement, with its
// invoices (recorded from goods received) and payments. Only for supplier.manage (owner, accountant).
import { useCallback, useState, type FormEvent } from 'react';
import { formatNaira } from '@dip-ledger/domain';
import {
  AGEING_BUCKET_LABEL,
  SUPPLIER_PAYMENT_METHODS,
  type AgeingBucketKey,
  type ReceiptToInvoice,
  type SupplierAgeingRow,
  type SupplierBalanceRow,
  type SupplierInvoiceInput,
  type SupplierInvoiceRow,
  type SupplierPaymentInput,
  type SupplierPaymentMethod,
  type SupplierPaymentRow,
  type SupplierStatement,
  type SupplierStatementLine,
} from '@dip-ledger/contracts';
import { api } from './api-client';
import { Card, Chip, DataTable, ErrorNote, LoadError, Loading, type Column } from './ui';
import { Outcome, errorText, useData } from './useData';
import {
  PAYMENT_METHOD_LABEL,
  STATEMENT_KIND_LABEL,
  formatShortDay,
  invoiceInputOf,
  overdueText,
  payInFull,
  paymentInputOf,
  paymentTotalKobo,
  type PaymentForm,
} from '../lib/supplier-money';
import { formatLagos } from '../lib/time';
import { Writes } from './plan-access';

const naira = (kobo: string) => `₦${formatNaira(BigInt(kobo))}`;
const BUCKETS = Object.keys(AGEING_BUCKET_LABEL) as AgeingBucketKey[];

function Problem({ text }: { text: string | null }) {
  return text ? <ErrorNote>{text}</ErrorNote> : null;
}

/** INV-12, INV-S6: every supplier with invoices, with what is owed, overdue, and the oldest due date. */
export function SupplierBalancesTable({
  rows,
  openId,
  onOpen,
}: {
  rows: readonly SupplierBalanceRow[];
  openId: string | null;
  onOpen: (row: SupplierBalanceRow) => void;
}) {
  const total = rows.reduce((sum, row) => sum + BigInt(row.balanceKobo), 0n);
  const overdue = rows.reduce((sum, row) => sum + BigInt(row.overdueKobo), 0n);
  const columns: Column<SupplierBalanceRow>[] = [
    { label: 'Supplier', title: true, cell: (row) => row.supplierName },
    { label: 'Owed', figure: true, cell: (row) => naira(row.balanceKobo) },
    { label: 'Overdue', figure: true, cell: (row) => naira(row.overdueKobo) },
    { label: 'Over 90 days', figure: true, cell: (row) => naira(row.ageing.over_90) },
    {
      label: 'Oldest due',
      cell: (row) => (row.oldestDueOn ? formatShortDay(row.oldestDueOn) : '—'),
    },
    {
      label: 'Statement',
      action: true,
      cell: (row) => (
        <button type="button" className="btn alt" onClick={() => onOpen(row)}>
          Statement
        </button>
      ),
    },
  ];
  return (
    <DataTable
      columns={columns}
      rows={rows}
      rowKey={(row) => row.supplierId}
      selected={(row) => row.supplierId === openId}
      caption="What is owed to each supplier"
      empty="Suppliers appear here once an invoice of theirs is recorded."
      footer={
        rows.length > 0
          ? ['All suppliers', `₦${formatNaira(total)}`, `₦${formatNaira(overdue)}`, '', '', '']
          : undefined
      }
    />
  );
}

/** The ageing buckets, oldest last (CTO default: not due, 1–30, 31–60, 61–90, over 90 days). */
export function AgeingStrip({ ageing }: { ageing: SupplierAgeingRow }) {
  return (
    <dl className="facts" aria-label="Ageing of what is owed">
      {BUCKETS.map((bucket) => (
        <div key={bucket}>
          <dt className="muted">{AGEING_BUCKET_LABEL[bucket]}</dt>
          <dd className="num">{naira(ageing[bucket])}</dd>
        </div>
      ))}
    </dl>
  );
}

type Correcting = { kind: 'void' | 'reverse'; id: string; label: string } | null;

/** INV-12: one supplier's statement: ageing, invoices, payments and the running balance. */
export function SupplierStatementCard({
  statement,
  onVoid,
  onReverse,
  onClose,
}: {
  statement: SupplierStatement;
  onVoid: (invoiceId: string, reason: string) => Promise<boolean>;
  onReverse: (paymentId: string, reason: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [correcting, setCorrecting] = useState<Correcting>(null);
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const start = (next: Correcting) => {
    setCorrecting(next);
    setReason('');
    setProblem(null);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!correcting) return;
    if (!reason.trim()) {
      setProblem('Give a reason.');
      return;
    }
    const done =
      correcting.kind === 'void'
        ? onVoid(correcting.id, reason.trim())
        : onReverse(correcting.id, reason.trim());
    void done.then((ok) => {
      if (ok) start(null);
    });
  };

  const invoiceColumns: Column<SupplierInvoiceRow>[] = [
    { label: 'Invoice', title: true, cell: (row) => row.invoiceNo },
    { label: 'Dated', cell: (row) => formatShortDay(row.invoiceDate) },
    { label: 'Due', cell: (row) => formatShortDay(row.dueOn) },
    { label: 'Amount', figure: true, cell: (row) => naira(row.amountKobo) },
    { label: 'Paid', figure: true, cell: (row) => naira(row.paidKobo) },
    { label: 'Still owed', figure: true, cell: (row) => naira(row.outstandingKobo) },
    {
      label: 'Status',
      cell: (row) => (
        <Chip
          tone={
            row.voidedAt
              ? 'closed'
              : BigInt(row.outstandingKobo) === 0n
                ? 'open'
                : row.daysOverdue > 0
                  ? 'stale'
                  : 'wait'
          }
        >
          {overdueText(row)}
        </Chip>
      ),
    },
    {
      label: 'Goods received',
      cell: (row) =>
        row.receipts
          .map((each) => `${each.stationName}, ${formatLagos(each.receivedAt)}`)
          .join('; '),
    },
    {
      label: 'Correct',
      action: true,
      cell: (row) =>
        row.voidedAt ? (
          <span className="sm muted">{row.voidReason}</span>
        ) : (
          <button
            type="button"
            className="btn alt"
            onClick={() => start({ kind: 'void', id: row.id, label: `invoice ${row.invoiceNo}` })}
          >
            Void…
          </button>
        ),
    },
  ];

  const paymentColumns: Column<SupplierPaymentRow>[] = [
    { label: 'Paid on', title: true, cell: (row) => formatShortDay(row.paidOn) },
    { label: 'How', cell: (row) => PAYMENT_METHOD_LABEL[row.method] },
    { label: 'Reference', cell: (row) => row.reference ?? '—' },
    { label: 'Amount', figure: true, cell: (row) => naira(row.amountKobo) },
    {
      label: 'Invoices',
      cell: (row) =>
        row.allocations.map((each) => `${each.invoiceNo} ${naira(each.amountKobo)}`).join('; '),
    },
    { label: 'Recorded by', cell: (row) => row.createdByName ?? '—' },
    {
      label: 'Correct',
      action: true,
      cell: (row) =>
        row.reversedAt ? (
          <Chip tone="closed">Reversed: {row.reverseReason}</Chip>
        ) : (
          <button
            type="button"
            className="btn alt"
            onClick={() =>
              start({
                kind: 'reverse',
                id: row.id,
                label: `the payment of ${naira(row.amountKobo)} on ${formatShortDay(row.paidOn)}`,
              })
            }
          >
            Reverse…
          </button>
        ),
    },
  ];

  const lineColumns: Column<SupplierStatementLine & { key: string }>[] = [
    { label: 'Date', title: true, cell: (row) => formatShortDay(row.on) },
    { label: 'What', cell: (row) => STATEMENT_KIND_LABEL[row.kind] },
    { label: 'Reference', cell: (row) => row.reference || '—' },
    {
      label: 'Owed more',
      figure: true,
      cell: (row) => (row.debitKobo === '0' ? '' : naira(row.debitKobo)),
    },
    {
      label: 'Owed less',
      figure: true,
      cell: (row) => (row.creditKobo === '0' ? '' : naira(row.creditKobo)),
    },
    { label: 'Balance', figure: true, cell: (row) => naira(row.balanceKobo) },
  ];

  return (
    <Card
      title={`${statement.supplierName}: ${naira(statement.balanceKobo)} owed`}
      sub={`Payment terms ${statement.paymentTermsDays} days. As at ${formatShortDay(statement.today)}.`}
      focus
      actions={
        <button type="button" className="btn alt" onClick={onClose}>
          Close
        </button>
      }
    >
      <AgeingStrip ageing={statement.ageing} />
      <h3>Invoices</h3>
      <DataTable
        columns={invoiceColumns}
        rows={statement.invoices}
        rowKey={(row) => row.id}
        caption="The supplier's invoices"
        empty="No invoice of this supplier is recorded yet."
      />
      <p className="sm muted">
        A wrong invoice is voided: reverse its payments first. Goods on an invoice can only be
        reversed once the invoice is voided.
      </p>
      <h3>Payments</h3>
      <DataTable
        columns={paymentColumns}
        rows={statement.payments}
        rowKey={(row) => row.id}
        caption="Payments to the supplier"
        empty="No payment to this supplier is recorded yet."
      />
      {correcting ? (
        <form className="limits" onSubmit={submit}>
          <Problem text={problem} />
          <p className="sm muted">
            {correcting.kind === 'void'
              ? `Void ${correcting.label}. It stays on the statement, and its goods can go on a right invoice.`
              : `Reverse ${correcting.label}. What it paid is owed again.`}
          </p>
          <label>
            Why?
            <input
              className="field"
              required
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <div className="actions">
            <button type="submit" className="btn danger">
              {correcting.kind === 'void' ? 'Void the invoice' : 'Reverse the payment'}
            </button>
            <button type="button" className="btn alt" onClick={() => start(null)}>
              Keep it
            </button>
          </div>
        </form>
      ) : null}
      <h3>Statement</h3>
      <DataTable
        columns={lineColumns}
        rows={statement.lines.map((line, index) => ({ ...line, key: String(index) }))}
        rowKey={(row) => row.key}
        caption="The supplier's statement, oldest first"
        empty="The statement starts with the first invoice."
      />
    </Card>
  );
}

/** INV-12: an invoice from the supplier's goods received; its amount is what they were received at. */
export function RecordInvoiceCard({
  supplierName,
  today,
  receipts,
  onSave,
  newId,
}: {
  supplierName: string;
  today: string;
  receipts: readonly ReceiptToInvoice[];
  onSave: (input: SupplierInvoiceInput) => Promise<boolean>;
  newId: () => string;
}) {
  const [invoiceNo, setInvoiceNo] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(today);
  const [ticked, setTicked] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const total = receipts
    .filter((each) => ticked.includes(each.id))
    .reduce((sum, each) => sum + BigInt(each.valueKobo), 0n);
  const toggle = (receipt: ReceiptToInvoice) => {
    const next = ticked.includes(receipt.id)
      ? ticked.filter((id) => id !== receipt.id)
      : [...ticked, receipt.id];
    setTicked(next);
    if (!invoiceNo && receipt.supplierInvoiceNo && !ticked.includes(receipt.id))
      setInvoiceNo(receipt.supplierInvoiceNo);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    let input: SupplierInvoiceInput;
    try {
      input = invoiceInputOf({ invoiceNo, invoiceDate, receiptIds: ticked, note: '' }, newId());
    } catch (error) {
      setProblem(errorText(error));
      return;
    }
    void onSave(input).then((done) => {
      if (done) {
        setInvoiceNo('');
        setTicked([]);
      }
    });
  };
  const columns: Column<ReceiptToInvoice>[] = [
    {
      label: 'On this invoice',
      action: true,
      cell: (row) => (
        <input
          type="checkbox"
          aria-label={`Goods received ${formatLagos(row.receivedAt)}`}
          checked={ticked.includes(row.id)}
          onChange={() => toggle(row)}
        />
      ),
    },
    { label: 'Received', title: true, cell: (row) => formatLagos(row.receivedAt) },
    { label: 'Station', cell: (row) => row.stationName },
    { label: 'Order', cell: (row) => row.orderNumber ?? '—' },
    { label: 'Supplier’s invoice no.', cell: (row) => row.supplierInvoiceNo ?? '—' },
    { label: 'Value', figure: true, cell: (row) => naira(row.valueKobo) },
  ];
  return (
    <Card
      title={`Record an invoice from ${supplierName}`}
      sub="Tick the goods received it is for. The amount is what they were received at."
    >
      <Problem text={problem} />
      <DataTable
        columns={columns}
        rows={receipts}
        rowKey={(row) => row.id}
        caption="Goods received not on an invoice yet"
        empty="Every delivery from this supplier is on an invoice."
      />
      {receipts.length > 0 ? (
        <form className="limits" onSubmit={submit}>
          <label>
            Invoice number
            <input
              className="field"
              required
              maxLength={60}
              value={invoiceNo}
              onChange={(event) => setInvoiceNo(event.target.value)}
            />
          </label>
          <label>
            Invoice date
            <input
              className="field"
              type="date"
              required
              max={today}
              value={invoiceDate}
              onChange={(event) => setInvoiceDate(event.target.value)}
            />
          </label>
          <p className="num">Amount: ₦{formatNaira(total)}</p>
          {/* TODO(PRD-GAP): may an invoice differ from its goods (a delivery charge, a discount)? Meanwhile: no. */}
          <div className="actions">
            <button type="submit" className="btn">
              Record the invoice
            </button>
          </div>
        </form>
      ) : null}
    </Card>
  );
}

/** INV-12: a payment split over the supplier's invoices still owed. Cash here does not touch a till. */
export function RecordPaymentCard({
  supplierName,
  today,
  open,
  onSave,
  newId,
}: {
  supplierName: string;
  today: string;
  open: readonly SupplierInvoiceRow[];
  onSave: (input: SupplierPaymentInput) => Promise<boolean>;
  newId: () => string;
}) {
  const empty: PaymentForm = {
    paidOn: today,
    method: 'transfer',
    reference: '',
    note: '',
    amounts: {},
  };
  const [form, setForm] = useState<PaymentForm>(empty);
  const [problem, setProblem] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    let input: SupplierPaymentInput;
    try {
      input = paymentInputOf(form, open, newId());
    } catch (error) {
      setProblem(errorText(error));
      return;
    }
    void onSave(input).then((done) => {
      if (done) setForm(empty);
    });
  };
  const columns: Column<SupplierInvoiceRow>[] = [
    { label: 'Invoice', title: true, cell: (row) => row.invoiceNo },
    { label: 'Due', cell: (row) => `${formatShortDay(row.dueOn)} (${overdueText(row)})` },
    { label: 'Still owed', figure: true, cell: (row) => naira(row.outstandingKobo) },
    {
      label: 'Pay now (₦)',
      cell: (row) => (
        <input
          className="field num"
          inputMode="decimal"
          aria-label={`Pay now on invoice ${row.invoiceNo}`}
          value={form.amounts[row.id] ?? ''}
          onChange={(event) =>
            setForm({ ...form, amounts: { ...form.amounts, [row.id]: event.target.value } })
          }
        />
      ),
    },
  ];
  return (
    <Card
      title={`Record a payment to ${supplierName}`}
      sub="Type what is paid on each invoice. Cash paid here does not touch a shift or a till."
      actions={
        open.length > 0 ? (
          <button
            type="button"
            className="btn alt"
            onClick={() => setForm({ ...form, amounts: payInFull(open) })}
          >
            Pay everything owed
          </button>
        ) : null
      }
    >
      <Problem text={problem} />
      <DataTable
        columns={columns}
        rows={open}
        rowKey={(row) => row.id}
        caption="Invoices still owed"
        empty="Nothing is owed to this supplier."
      />
      {open.length > 0 ? (
        <form className="limits" onSubmit={submit}>
          <label>
            Paid on
            <input
              className="field"
              type="date"
              required
              max={today}
              value={form.paidOn}
              onChange={(event) => setForm({ ...form, paidOn: event.target.value })}
            />
          </label>
          <label>
            How
            <select
              className="field"
              value={form.method}
              onChange={(event) =>
                setForm({ ...form, method: event.target.value as SupplierPaymentMethod })
              }
            >
              {SUPPLIER_PAYMENT_METHODS.map((method) => (
                <option key={method} value={method}>
                  {PAYMENT_METHOD_LABEL[method]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Reference
            <input
              className="field"
              maxLength={120}
              value={form.reference}
              onChange={(event) => setForm({ ...form, reference: event.target.value })}
            />
          </label>
          <p className="num">Total: ₦{formatNaira(paymentTotalKobo(form.amounts))}</p>
          {/* TODO(PRD-GAP): paying ahead of an invoice, or more than is owed. Meanwhile: refused. */}
          <div className="actions">
            <button type="submit" className="btn">
              Record the payment
            </button>
          </div>
        </form>
      ) : null}
    </Card>
  );
}

interface MoneyData {
  balances: SupplierBalanceRow[];
  statement: SupplierStatement | null;
  receipts: ReceiptToInvoice[];
}

/**
 * INV-12: the Suppliers tab's money part, for supplier.manage only. What is owed to each supplier; Statement
 * opens one supplier's statement with Record an invoice and Record a payment under it.
 */
export function SupplierMoney({
  suppliers,
}: {
  /** The current suppliers, so one with no invoice yet can still be opened. */
  suppliers: readonly { id: string; name: string }[];
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const load = useCallback(async (): Promise<MoneyData> => {
    const [balances, statement, receipts] = await Promise.all([
      api.stock.supplierBalances(),
      openId ? api.stock.supplierStatement(openId) : Promise.resolve(null),
      openId ? api.stock.receiptsToInvoice(openId) : Promise.resolve([]),
    ]);
    return { balances, statement, receipts };
  }, [openId]);
  const { data, act, message, loadFailed, reload } = useData(load);
  const newId = () => crypto.randomUUID();
  const others = suppliers.filter(
    (supplier) => !data?.balances.some((row) => row.supplierId === supplier.id),
  );
  const statement = data?.statement?.supplierId === openId ? data?.statement : null;
  return (
    <>
      <Outcome message={message} />
      <Card
        title="What is owed to suppliers"
        sub="From the invoices recorded against goods received, less what is paid."
        actions={
          others.length > 0 ? (
            <select
              className="field"
              aria-label="Open the statement of another supplier"
              value=""
              onChange={(event) => setOpenId(event.target.value || null)}
            >
              <option value="">Another supplier…</option>
              {others.map((supplier) => (
                <option key={supplier.id} value={supplier.id}>
                  {supplier.name}
                </option>
              ))}
            </select>
          ) : null
        }
      >
        {data ? (
          <SupplierBalancesTable
            rows={data.balances}
            openId={openId}
            onOpen={(row) => setOpenId(row.supplierId)}
          />
        ) : loadFailed ? (
          <LoadError onRetry={reload}>What is owed could not be loaded.</LoadError>
        ) : (
          <Loading lines={4} label="Loading what is owed" />
        )}
      </Card>
      {statement && data ? (
        <>
          <SupplierStatementCard
            key={statement.supplierId}
            statement={statement}
            onClose={() => setOpenId(null)}
            onVoid={(invoiceId, reason) =>
              act(async () => api.stock.voidSupplierInvoice(invoiceId, reason), 'Invoice voided.')
            }
            onReverse={(paymentId, reason) =>
              act(
                async () => api.stock.reverseSupplierPayment(paymentId, reason),
                'Payment reversed.',
              )
            }
          />
          <Writes>
            <RecordInvoiceCard
              key={`invoice-${statement.supplierId}`}
              supplierName={statement.supplierName}
              today={statement.today}
              receipts={data.receipts}
              newId={newId}
              onSave={(input) =>
                act(
                  async () => api.stock.recordSupplierInvoice(statement.supplierId, input),
                  'Invoice recorded.',
                )
              }
            />
          </Writes>
          <Writes>
            <RecordPaymentCard
              key={`payment-${statement.supplierId}`}
              supplierName={statement.supplierName}
              today={statement.today}
              open={statement.invoices.filter(
                (invoice) => !invoice.voidedAt && BigInt(invoice.outstandingKobo) > 0n,
              )}
              newId={newId}
              onSave={(input) =>
                act(
                  async () => api.stock.recordSupplierPayment(statement.supplierId, input),
                  'Payment recorded.',
                )
              }
            />
          </Writes>
        </>
      ) : openId && !loadFailed ? (
        <Loading lines={6} label="Loading the statement" />
      ) : null}
    </>
  );
}
