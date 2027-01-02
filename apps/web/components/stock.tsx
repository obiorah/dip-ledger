'use client';

// INV-02, INV-11: the Shop stock page's parts: the orders and their panel, the new-order form, the suppliers
// and their form.
import { useState, type FormEvent } from 'react';
import {
  formatNaira,
  lineAmountKobo,
  parseNaira,
  parseQuantity,
  quantityWithUnit,
} from '@dip-ledger/domain';
import type {
  PurchaseOrderInput,
  PurchaseOrderRow,
  PurchaseOrderStatus,
  StockItemOption,
  SupplierInput,
  SupplierRow,
} from '@dip-ledger/contracts';
import { Card, Chip, DataTable, ErrorNote, Panel, type ChipTone, type Column } from './ui';
import { errorText } from './useData';
import {
  NO_LINE,
  NO_ORDER,
  NO_SUPPLIER,
  ORDER_STATUS_LABEL,
  orderInputOf,
  supplierFormOf,
  supplierInputOf,
  type OrderForm,
  type SupplierForm,
} from '../lib/stock';
import { formatDay, formatLagos } from '../lib/time';
import { Writes, useViewOnly } from './plan-access';

const naira = (kobo: string) => `₦${formatNaira(BigInt(kobo))}`;

const STATUS_TONE: Record<PurchaseOrderStatus, ChipTone> = {
  draft: 'plain',
  sent: 'wait',
  partly_received: 'open',
  received: 'closed',
  cancelled: 'stale',
};

function StatusChip({ status }: { status: PurchaseOrderStatus }) {
  return <Chip tone={STATUS_TONE[status]}>{ORDER_STATUS_LABEL[status]}</Chip>;
}

function Problem({ text }: { text: string | null }) {
  return text ? (
    <ErrorNote>
      <p>{text}</p>
    </ErrorNote>
  ) : null;
}

export function OrderTable({
  rows,
  onOpen,
  openId,
}: {
  rows: readonly PurchaseOrderRow[];
  onOpen: (row: PurchaseOrderRow) => void;
  openId: string | null;
}) {
  const columns: Column<PurchaseOrderRow>[] = [
    { label: 'Order', title: true, cell: (row) => row.number },
    { label: 'Supplier', cell: (row) => row.supplierName },
    { label: 'Status', cell: (row) => <StatusChip status={row.status} /> },
    { label: 'Expected', cell: (row) => (row.expectedOn ? formatDay(row.expectedOn) : '—') },
    { label: 'Items', figure: true, cell: (row) => row.lines.length },
    { label: 'Total', figure: true, cell: (row) => naira(row.totalKobo) },
    {
      label: 'Open',
      action: true,
      cell: (row) => (
        <button type="button" className="btn alt" onClick={() => onOpen(row)}>
          Open
        </button>
      ),
    },
  ];
  return (
    <DataTable
      columns={columns}
      rows={rows}
      rowKey={(row) => row.id}
      selected={(row) => row.id === openId}
      empty="Orders you make to suppliers appear here."
    />
  );
}

export function OrderPanel({
  order,
  supplierEmail,
  onClose,
  onSend,
  onCancel,
  onPdf,
}: {
  order: PurchaseOrderRow | null;
  supplierEmail: string | null;
  onClose: () => void;
  onSend: (email: string | null) => Promise<boolean>;
  onCancel: (reason: string) => Promise<boolean>;
  onPdf: () => Promise<void>;
}) {
  const [email, setEmail] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const viewOnly = useViewOnly();
  const shownEmail = email ?? supplierEmail ?? '';
  const columns: Column<PurchaseOrderRow['lines'][number]>[] = [
    { label: 'Item', title: true, cell: (line) => line.productName },
    {
      label: 'Quantity',
      figure: true,
      cell: (line) => quantityWithUnit(BigInt(line.quantityMilli), line.unitName),
    },
    { label: 'Unit cost', figure: true, cell: (line) => naira(line.unitCostKobo) },
    { label: 'Amount', figure: true, cell: (line) => naira(line.lineTotalKobo) },
  ];
  const pdf = () => {
    setProblem(null);
    onPdf().catch((error: unknown) => setProblem(errorText(error)));
  };
  return (
    <Panel
      open={order !== null}
      onClose={onClose}
      title={order ? `${order.number} to ${order.supplierName}` : 'Order'}
      sub={order ? `${order.stationName} · made ${formatLagos(order.createdAt)}` : undefined}
    >
      {order ? (
        <>
          <p>
            <StatusChip status={order.status} />
            {order.expectedOn ? ` Expected ${formatDay(order.expectedOn)}.` : null}
          </p>
          <DataTable
            columns={columns}
            rows={order.lines}
            rowKey={(line) => line.id}
            empty="This order has no items."
            footer={['Total', '', '', naira(order.totalKobo)]}
          />
          <p className="sm muted">Costs include VAT.</p>
          {order.note ? <p>{order.note}</p> : null}
          {order.email ? (
            <p className="sm muted">
              {order.email.status === 'sent'
                ? `Emailed to ${order.email.address} ${formatLagos(order.email.sentAt)}.`
                : order.email.status === 'failed'
                  ? `The email to ${order.email.address} could not be sent.`
                  : `Being emailed to ${order.email.address}.`}
            </p>
          ) : order.sentAt ? (
            <p className="sm muted">Marked sent {formatLagos(order.sentAt)}.</p>
          ) : null}
          {order.cancelledAt ? (
            <p className="sm muted">
              Cancelled {formatLagos(order.cancelledAt)}: {order.cancelReason}
            </p>
          ) : null}
          <Problem text={problem} />
          <div className="actions">
            <button type="button" className="btn alt" onClick={pdf}>
              Open the PDF
            </button>
          </div>
          {order.status === 'draft' ? (
            <Writes>
              <form
                className="limits"
                onSubmit={(event) => {
                  event.preventDefault();
                  void onSend(shownEmail.trim() || null);
                }}
              >
                <label>
                  Supplier&apos;s email
                  <input
                    className="field"
                    type="email"
                    value={shownEmail}
                    onChange={(event) => setEmail(event.target.value)}
                  />
                </label>
                <p className="sm muted">
                  With an email address, the supplier gets the order as a PDF. Without one, the
                  order is only marked sent.
                </p>
                <button type="submit" className="btn">
                  {shownEmail.trim() ? 'Email the order' : 'Mark as sent'}
                </button>
              </form>
            </Writes>
          ) : null}
          {!viewOnly && (order.status === 'draft' || order.status === 'sent') ? (
            cancelling ? (
              <form
                className="limits"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!reason.trim()) {
                    setProblem('Say why the order is cancelled.');
                    return;
                  }
                  void onCancel(reason.trim());
                }}
              >
                <label>
                  Why is it cancelled?
                  <input
                    className="field"
                    required
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </label>
                <div className="actions">
                  <button type="submit" className="btn danger">
                    Cancel the order
                  </button>
                  <button type="button" className="btn alt" onClick={() => setCancelling(false)}>
                    Keep it
                  </button>
                </div>
              </form>
            ) : (
              <div className="actions">
                <button type="button" className="btn alt" onClick={() => setCancelling(true)}>
                  Cancel the order…
                </button>
              </div>
            )
          ) : null}
        </>
      ) : null}
    </Panel>
  );
}

/** INV-02: a new order. One line per item and unit; the cost is per that unit, with VAT. */
export function OrderSetup({
  stationId,
  suppliers,
  items,
  onCreate,
}: {
  stationId: string;
  suppliers: readonly SupplierRow[];
  items: readonly StockItemOption[];
  onCreate: (input: PurchaseOrderInput) => Promise<boolean>;
}) {
  const [form, setForm] = useState<OrderForm>(NO_ORDER);
  const [problem, setProblem] = useState<string | null>(null);
  const setLine = (index: number, change: Partial<OrderForm['lines'][number]>) =>
    setForm({
      ...form,
      lines: form.lines.map((line, at) => (at === index ? { ...line, ...change } : line)),
    });
  const total = form.lines.reduce((sum, line) => {
    const quantity = parseQuantity(line.quantity.trim());
    const cost = parseNaira(line.unitCost.trim());
    return quantity !== null && cost !== null ? sum + lineAmountKobo(quantity, cost) : sum;
  }, 0n);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    let input: PurchaseOrderInput;
    try {
      input = orderInputOf(stationId, form);
    } catch (error) {
      setProblem(errorText(error));
      return;
    }
    void onCreate(input).then((done) => {
      if (done) setForm(NO_ORDER);
    });
  };
  if (suppliers.length === 0)
    return (
      <Card title="New order">
        <p className="muted">Add a supplier first, on the Suppliers tab.</p>
      </Card>
    );
  return (
    <Card title="New order" sub="Costs include VAT. The order stays a draft until you send it.">
      <Problem text={problem} />
      <form onSubmit={submit} className="limits">
        <label>
          Supplier
          <select
            className="field"
            required
            value={form.supplierId}
            onChange={(event) => setForm({ ...form, supplierId: event.target.value })}
          >
            <option value="">Choose a supplier</option>
            {suppliers.map((each) => (
              <option key={each.id} value={each.id}>
                {each.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Expected on
          <input
            className="field"
            type="date"
            value={form.expectedOn}
            onChange={(event) => setForm({ ...form, expectedOn: event.target.value })}
          />
        </label>
        {form.lines.map((line, index) => {
          const item = items.find((each) => each.id === line.productId);
          return (
            <fieldset key={index} className="order-line">
              <legend>Line {index + 1}</legend>
              <label>
                Item
                <select
                  className="field"
                  value={line.productId}
                  onChange={(event) =>
                    setLine(index, { productId: event.target.value, unitId: '' })
                  }
                >
                  <option value="">Choose an item</option>
                  {items.map((each) => (
                    <option key={each.id} value={each.id}>
                      {each.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Unit
                <select
                  className="field"
                  value={line.unitId}
                  disabled={!item}
                  onChange={(event) => setLine(index, { unitId: event.target.value })}
                >
                  <option value="">{item ? item.unit : 'Base unit'}</option>
                  {item?.packs.map((pack) => (
                    <option key={pack.id} value={pack.id}>
                      {`${pack.name} (${quantityWithUnit(BigInt(pack.factorMilli), item.unit)})`}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                How many
                <input
                  className="field num"
                  inputMode="decimal"
                  value={line.quantity}
                  onChange={(event) => setLine(index, { quantity: event.target.value })}
                />
              </label>
              <label>
                Unit cost with VAT (₦)
                <input
                  className="field num"
                  inputMode="decimal"
                  value={line.unitCost}
                  onChange={(event) => setLine(index, { unitCost: event.target.value })}
                />
              </label>
              {form.lines.length > 1 ? (
                <button
                  type="button"
                  className="btn alt"
                  onClick={() =>
                    setForm({ ...form, lines: form.lines.filter((_, at) => at !== index) })
                  }
                >
                  Remove line {index + 1}
                </button>
              ) : null}
            </fieldset>
          );
        })}
        <button
          type="button"
          className="btn alt"
          onClick={() => setForm({ ...form, lines: [...form.lines, NO_LINE] })}
        >
          Add a line
        </button>
        <label>
          Note to the supplier
          <input
            className="field"
            value={form.note}
            onChange={(event) => setForm({ ...form, note: event.target.value })}
          />
        </label>
        <p className="figure">Total ₦{formatNaira(total)}</p>
        <button type="submit" className="btn">
          Make the order
        </button>
      </form>
    </Card>
  );
}

export function SupplierTable({
  rows,
  mayManage,
  onChange,
  onArchive,
  openId,
}: {
  rows: readonly SupplierRow[];
  mayManage: boolean;
  onChange: (row: SupplierRow) => void;
  onArchive: (row: SupplierRow) => void;
  openId: string | null;
}) {
  const columns: Column<SupplierRow>[] = [
    { label: 'Supplier', title: true, cell: (row) => row.name },
    { label: 'Contact', cell: (row) => row.contactName ?? '—' },
    { label: 'Phone', cell: (row) => row.phone ?? '—' },
    { label: 'Email', cell: (row) => row.email ?? '—' },
    ...(mayManage
      ? ([
          {
            label: 'Terms',
            cell: (row) => (row.paymentTermsDays === null ? '—' : `${row.paymentTermsDays} days`),
          },
          {
            label: 'Bank',
            cell: (row) =>
              row.bankAccountNumber ? `${row.bankName ?? ''} ${row.bankAccountNumber}`.trim() : '—',
          },
          {
            label: 'Change',
            action: true,
            cell: (row) => (
              <span className="actions">
                <button type="button" className="btn alt" onClick={() => onChange(row)}>
                  Change
                </button>
                <button type="button" className="btn alt" onClick={() => onArchive(row)}>
                  {row.archivedAt ? 'Restore' : 'Archive'}
                </button>
              </span>
            ),
          },
        ] satisfies Column<SupplierRow>[])
      : []),
  ];
  return (
    <DataTable
      columns={columns}
      rows={rows}
      rowKey={(row) => row.id}
      selected={(row) => row.id === openId}
      empty="The suppliers you order from appear here."
    />
  );
}

/** INV-11: a supplier's details. Terms and bank details: supplier.manage only, which this form needs. */
export function SupplierSetup({
  row,
  onSave,
  onDone,
}: {
  row: SupplierRow | null;
  onSave: (input: SupplierInput) => Promise<boolean>;
  onDone: () => void;
}) {
  const [form, setForm] = useState<SupplierForm>(row ? supplierFormOf(row) : NO_SUPPLIER);
  const [problem, setProblem] = useState<string | null>(null);
  const text = (
    key: keyof SupplierForm,
    label: string,
    mode: 'text' | 'numeric' | 'email' = 'text',
  ) => (
    <label>
      {label}
      <input
        className={mode === 'numeric' ? 'field num' : 'field'}
        type={mode === 'email' ? 'email' : 'text'}
        inputMode={mode === 'numeric' ? 'numeric' : undefined}
        required={key === 'name' || key === 'paymentTermsDays'}
        value={form[key]}
        onChange={(event) => setForm({ ...form, [key]: event.target.value })}
      />
    </label>
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    let input: SupplierInput;
    try {
      input = supplierInputOf(form);
    } catch (error) {
      setProblem(errorText(error));
      return;
    }
    void onSave(input).then((done) => {
      if (done) {
        setForm(NO_SUPPLIER);
        onDone();
      }
    });
  };
  return (
    <Card
      title={row ? `Change ${row.name}` : 'New supplier'}
      sub="A change of bank details is kept in the audit log with the old and new values."
    >
      <Problem text={problem} />
      <form onSubmit={submit} className="limits">
        {text('name', 'Name')}
        {text('contactName', 'Contact person')}
        {text('phone', 'Phone')}
        {text('email', 'Email', 'email')}
        {text('address', 'Address')}
        {text('paymentTermsDays', 'Payment terms (days)', 'numeric')}
        {text('bankName', 'Bank')}
        {text('bankAccountNumber', 'Account number (NUBAN)', 'numeric')}
        {text('bankAccountName', 'Account name')}
        <div className="actions">
          <button type="submit" className="btn">
            {row ? 'Save the changes' : 'Add the supplier'}
          </button>
          {row ? (
            <button type="button" className="btn alt" onClick={onDone}>
              Leave it
            </button>
          ) : null}
        </div>
      </form>
    </Card>
  );
}
