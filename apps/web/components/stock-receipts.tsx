'use client';

// INV-01, INV-03, INV-04, INV-11: the Shop stock page's goods received, their panel and form, the stock on
// hand and a supplier's prices.
import { useState, type FormEvent } from 'react';
import {
  formatNaira,
  lineAmountKobo,
  parseNaira,
  parseQuantity,
  quantityWithUnit,
} from '@dip-ledger/domain';
import type {
  GoodsReceiptInput,
  GoodsReceiptRow,
  GoodsReceiptStatus,
  PurchaseOrderRow,
  StockItemOption,
  StockLevelRow,
  SupplierPriceRow,
  SupplierRow,
} from '@dip-ledger/contracts';
import { Card, Chip, DataTable, ErrorNote, Panel, type ChipTone, type Column } from './ui';
import { errorText } from './useData';
import {
  NO_RECEIPT,
  NO_RECEIPT_LINE,
  RECEIPT_STATUS_LABEL,
  leftOnLineMilli,
  isFurtherPart,
  linesOver,
  withAnotherExpiry,
  receiptFormOf,
  receiptInputOf,
  type ReceiptForm,
} from '../lib/stock';
import { formatDay, formatLagos } from '../lib/time';
import { OverlapWarning } from './stock-overlaps';
import { useViewOnly } from './plan-access';

const naira = (kobo: string) => `₦${formatNaira(BigInt(kobo))}`;
const quantity = (milli: string | bigint, unit: string) =>
  quantityWithUnit(typeof milli === 'bigint' ? milli : BigInt(milli), unit);

const STATUS_TONE: Record<GoodsReceiptStatus, ChipTone> = {
  posted: 'closed',
  pending_approval: 'wait',
  rejected: 'stale',
  reversed: 'stale',
};

function ReceiptChip({ status }: { status: GoodsReceiptStatus }) {
  return <Chip tone={STATUS_TONE[status]}>{RECEIPT_STATUS_LABEL[status]}</Chip>;
}

function Problem({ text }: { text: string | null }) {
  return text ? (
    <ErrorNote>
      <p>{text}</p>
    </ErrorNote>
  ) : null;
}

export function ReceiptTable({
  rows,
  onOpen,
  openId,
  empty = 'Goods received at this station appear here.',
  showStation = false,
}: {
  rows: readonly GoodsReceiptRow[];
  onOpen: (row: GoodsReceiptRow) => void;
  openId: string | null;
  empty?: string;
  showStation?: boolean;
}) {
  const columns: Column<GoodsReceiptRow>[] = [
    { label: 'Received', title: true, cell: (row) => formatLagos(row.receivedAt) },
    ...(showStation ? [{ label: 'Station', cell: (row: GoodsReceiptRow) => row.stationName }] : []),
    { label: 'Supplier', cell: (row) => row.supplierName },
    { label: 'Order', cell: (row) => row.orderNumber ?? 'No order' },
    { label: 'Status', cell: (row) => <ReceiptChip status={row.status} /> },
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
      empty={empty}
    />
  );
}

/**
 * INV-03, INV-04: one receipt. A holder of stock.adjustment.approve at the station approves or rejects one
 * that waits, except the person who received it (ROLE-03); a posted one is reversed whole with a reason.
 */
export function ReceiptPanel({
  receipt,
  myUserId,
  mayApprove,
  onClose,
  onDecide,
  onReverse,
}: {
  receipt: GoodsReceiptRow | null;
  myUserId: string | null;
  mayApprove: boolean;
  onClose: () => void;
  onDecide: (decision: 'approve' | 'reject', note: string) => Promise<boolean>;
  onReverse: (reason: string) => Promise<boolean>;
}) {
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [reversing, setReversing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const columns: Column<GoodsReceiptRow['lines'][number]>[] = [
    { label: 'Item', title: true, cell: (line) => line.productName },
    {
      label: 'Quantity',
      figure: true,
      cell: (line) => quantity(line.quantityMilli, line.unitName),
    },
    { label: 'Unit cost', figure: true, cell: (line) => naira(line.unitCostKobo) },
    { label: 'Amount', figure: true, cell: (line) => naira(line.lineTotalKobo) },
    {
      label: 'Batch',
      cell: (line) =>
        line.expiresOn
          ? `${line.batchNo ? `${line.batchNo}, ` : ''}expires ${formatDay(line.expiresOn)}`
          : '—',
    },
    {
      label: 'Against the order',
      cell: (line) =>
        line.quantityOver || line.costOver ? (
          <Chip tone="back">
            {line.quantityOver && line.costOver
              ? 'Quantity and cost over 10%'
              : line.quantityOver
                ? 'Quantity over 10%'
                : 'Cost over 10%'}
          </Chip>
        ) : (
          '—'
        ),
    },
  ];
  const viewOnly = useViewOnly();
  const own = receipt !== null && receipt.receivedBy === myUserId;
  return (
    <Panel
      open={receipt !== null}
      onClose={onClose}
      title={receipt ? `Goods from ${receipt.supplierName}` : 'Goods received'}
      sub={
        receipt
          ? `${receipt.stationName} · ${formatLagos(receipt.receivedAt)}${receipt.receivedByName ? ` by ${receipt.receivedByName}` : ''}`
          : undefined
      }
    >
      {receipt ? (
        <>
          <p>
            <ReceiptChip status={receipt.status} />
            {receipt.orderNumber ? ` Against ${receipt.orderNumber}.` : ' Without an order.'}
            {receipt.supplierInvoiceNo ? ` Invoice ${receipt.supplierInvoiceNo}.` : null}
          </p>
          {receipt.status === 'pending_approval' && receipt.orderCancelled ? (
            <p className="sm">
              The order was cancelled. These goods were received on a phone that was offline; they
              stay on the premises, not in stock, until they are approved. The order stays
              cancelled.
            </p>
          ) : null}
          {receipt.status === 'pending_approval' &&
          receipt.lines.some((line) => line.quantityOver || line.costOver) ? (
            <p className="sm">
              More than 10% above the order. The goods stay on the premises, not in stock, until
              they are approved.
            </p>
          ) : null}
          {receipt.status === 'pending_approval' ? (
            <OverlapWarning overlaps={receipt.overlaps} approving="receipt" />
          ) : null}
          <DataTable
            columns={columns}
            rows={receipt.lines}
            rowKey={(line) => line.id}
            empty="This receipt has no items."
            footer={['Total', '', '', naira(receipt.totalKobo), '', '']}
          />
          <p className="sm muted">Costs include VAT.</p>
          {receipt.note ? <p>{receipt.note}</p> : null}
          {receipt.decidedAt ? (
            <p className="sm muted">
              {receipt.status === 'rejected' ? 'Rejected' : 'Approved'}{' '}
              {formatLagos(receipt.decidedAt)}
              {receipt.decidedByName ? ` by ${receipt.decidedByName}` : ''}
              {receipt.decisionNote ? `: ${receipt.decisionNote}` : '.'}
            </p>
          ) : null}
          {receipt.reversedAt ? (
            <p className="sm muted">
              Reversed {formatLagos(receipt.reversedAt)}
              {receipt.reversedByName ? ` by ${receipt.reversedByName}` : ''}:{' '}
              {receipt.reverseReason}
            </p>
          ) : null}
          <Problem text={problem} />
          {receipt.status === 'pending_approval' && mayApprove && !viewOnly ? (
            own ? (
              <p className="sm muted">You received these goods, so someone else approves them.</p>
            ) : (
              <form
                className="limits"
                onSubmit={(event) => {
                  event.preventDefault();
                  void onDecide('approve', note.trim());
                }}
              >
                <label>
                  Note (needed to reject)
                  <input
                    className="field"
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                  />
                </label>
                <div className="actions">
                  <button type="submit" className="btn">
                    Approve: put them in stock
                  </button>
                  <button
                    type="button"
                    className="btn danger"
                    onClick={() => {
                      setProblem(null);
                      if (!note.trim()) {
                        setProblem('Say why the goods are rejected.');
                        return;
                      }
                      void onDecide('reject', note.trim());
                    }}
                  >
                    Reject: they go back
                  </button>
                </div>
              </form>
            )
          ) : null}
          {receipt.status === 'posted' && mayApprove && !viewOnly ? (
            reversing ? (
              <form
                className="limits"
                onSubmit={(event) => {
                  event.preventDefault();
                  setProblem(null);
                  if (!reason.trim()) {
                    setProblem('Say why the receipt is reversed.');
                    return;
                  }
                  void onReverse(reason.trim());
                }}
              >
                <p className="sm muted">
                  The whole receipt comes out of stock. Enter the goods again as they came.
                </p>
                <label>
                  Why is it reversed?
                  <input
                    className="field"
                    required
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </label>
                <div className="actions">
                  <button type="submit" className="btn danger">
                    Reverse the receipt
                  </button>
                  <button type="button" className="btn alt" onClick={() => setReversing(false)}>
                    Keep it
                  </button>
                </div>
              </form>
            ) : (
              <div className="actions">
                <button type="button" className="btn alt" onClick={() => setReversing(true)}>
                  Reverse the receipt…
                </button>
              </div>
            )
          ) : null}
        </>
      ) : null}
    </Panel>
  );
}

/** INV-03: goods received in the back office, against an open order or without one. */
export function ReceiptSetup({
  stationId,
  orders,
  suppliers,
  items,
  onCreate,
}: {
  stationId: string;
  /** The station's orders sent and not yet all received. */
  orders: readonly PurchaseOrderRow[];
  suppliers: readonly SupplierRow[];
  items: readonly StockItemOption[];
  onCreate: (input: GoodsReceiptInput) => Promise<boolean>;
}) {
  const [form, setForm] = useState<ReceiptForm>(NO_RECEIPT);
  const [problem, setProblem] = useState<string | null>(null);
  const order = orders.find((each) => each.id === form.orderId) ?? null;
  const over = linesOver(form, order, items);
  const setLine = (index: number, change: Partial<ReceiptForm['lines'][number]>) =>
    setForm({
      ...form,
      lines: form.lines.map((line, at) => (at === index ? { ...line, ...change } : line)),
    });
  const total = form.lines.reduce((sum, line) => {
    const count = parseQuantity(line.quantity.trim());
    const cost = parseNaira(line.unitCost.trim());
    return count !== null && cost !== null ? sum + lineAmountKobo(count, cost) : sum;
  }, 0n);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    let input: GoodsReceiptInput;
    try {
      input = receiptInputOf(stationId, form, items);
    } catch (error) {
      setProblem(errorText(error));
      return;
    }
    void onCreate(input).then((done) => {
      if (done) setForm(NO_RECEIPT);
    });
  };
  return (
    <Card
      title="Receive goods"
      sub="Type the cost with VAT, as on the supplier's invoice. Leave a line empty if it did not come."
    >
      {/* TODO(PRD-GAP): the typed cost is taken to include VAT (CTO default, 28 Dec). */}
      <Problem text={problem} />
      <form onSubmit={submit} className="limits">
        <label>
          Against an order
          <select
            className="field"
            value={form.orderId}
            onChange={(event) => {
              const chosen = orders.find((each) => each.id === event.target.value);
              setForm(chosen ? receiptFormOf(chosen) : NO_RECEIPT);
            }}
          >
            <option value="">No order</option>
            {orders.map((each) => (
              <option key={each.id} value={each.id}>
                {`${each.number} · ${each.supplierName}`}
              </option>
            ))}
          </select>
        </label>
        {order ? null : (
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
        )}
        <label>
          Supplier&apos;s invoice or delivery note number
          <input
            className="field"
            value={form.supplierInvoiceNo}
            onChange={(event) => setForm({ ...form, supplierInvoiceNo: event.target.value })}
          />
        </label>
        {form.lines.map((line, index) => {
          const item = items.find((each) => each.id === line.productId);
          const orderLine = order?.lines.find((each) => each.id === line.orderLineId);
          const unitName = orderLine
            ? orderLine.unitName
            : (item?.packs.find((pack) => pack.id === line.unitId)?.name ?? item?.unit ?? 'unit');
          return (
            <fieldset key={index} className="order-line">
              <legend>
                {orderLine
                  ? `${orderLine.productName}: ordered ${quantity(orderLine.quantityMilli, orderLine.unitName)}, ${quantity(leftOnLineMilli(orderLine), orderLine.unitName)} left`
                  : `Line ${index + 1}`}
              </legend>
              {orderLine ? null : (
                <>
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
                          {`${pack.name} (${quantity(pack.factorMilli, item.unit)})`}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              <label>
                {`How many came (${unitName})`}
                <input
                  className="field num"
                  inputMode="decimal"
                  value={line.quantity}
                  onChange={(event) => setLine(index, { quantity: event.target.value })}
                />
              </label>
              <label>
                {`Cost of one ${unitName} with VAT (₦)`}
                <input
                  className="field num"
                  inputMode="decimal"
                  value={line.unitCost}
                  onChange={(event) => setLine(index, { unitCost: event.target.value })}
                />
              </label>
              {item?.trackExpiry ? (
                <>
                  <label>
                    Batch number
                    <input
                      className="field"
                      value={line.batchNo}
                      onChange={(event) => setLine(index, { batchNo: event.target.value })}
                    />
                  </label>
                  <label>
                    Expires on
                    <input
                      className="field"
                      type="date"
                      required={line.quantity.trim() !== ''}
                      value={line.expiresOn}
                      onChange={(event) => setLine(index, { expiresOn: event.target.value })}
                    />
                  </label>
                </>
              ) : null}
              {item?.trackExpiry ? (
                <button
                  type="button"
                  className="btn alt"
                  onClick={() => setForm(withAnotherExpiry(form, index))}
                >
                  Add another expiry date
                </button>
              ) : null}
              {over.has(index) ? (
                <p className="sm">More than 10% above the order: this item waits for approval.</p>
              ) : null}
              {(!orderLine || isFurtherPart(form, index)) && form.lines.length > 1 ? (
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
        {/* INV-04 (CTO, 29 Dec): every line of a receipt against an order is one of its lines, so the
            server checks it against the 10%. Goods that were not ordered go on a receipt of their own. */}
        {order ? (
          <p className="sm muted">
            Goods that were not on the order go on a receipt of their own: choose &ldquo;No
            order&rdquo;.
          </p>
        ) : (
          <button
            type="button"
            className="btn alt"
            onClick={() => setForm({ ...form, lines: [...form.lines, NO_RECEIPT_LINE] })}
          >
            Add an item
          </button>
        )}
        <label>
          Note
          <input
            className="field"
            value={form.note}
            onChange={(event) => setForm({ ...form, note: event.target.value })}
          />
        </label>
        {over.size > 0 ? (
          <p className="sm">
            This delivery is more than 10% above the order. The goods stay on the premises, not in
            stock, until a manager approves them.
          </p>
        ) : null}
        <p className="figure">Total ₦{formatNaira(total)}</p>
        <button type="submit" className="btn">
          Save the goods received
        </button>
      </form>
    </Card>
  );
}

/**
 * INV-01, BR-MRT-01: stock on hand, the sum of the ledger. The average cost is for supplier.manage only; an
 * item never received at a price says "Cost missing", never ₦0.
 */
export function StockLevelTable({
  rows,
  showsCost,
  openId = null,
  onMovements,
  empty,
}: {
  rows: readonly StockLevelRow[];
  showsCost: boolean;
  /** What an empty table says instead. */
  empty?: string;
  /** The item whose movements are open under the table. */
  openId?: string | null;
  /** INV-01: opens the item's ledger entries; not offered while its stock is hidden by a count. */
  onMovements?: (row: StockLevelRow) => void;
}) {
  // A station can carry thousands of items: find them by name and show a page at a time.
  const [typed, setTyped] = useState('');
  const [offset, setOffset] = useState(0);
  const words = typed.trim().toLowerCase();
  const found = words ? rows.filter((row) => row.productName.toLowerCase().includes(words)) : rows;
  const shown = found.slice(offset, offset + LEVELS_PAGE);
  const cost = (row: StockLevelRow) =>
    row.costMissing ? (
      <Chip tone="wait">Cost missing</Chip>
    ) : row.averageMillikobo !== null ? (
      `${perUnit(row.averageMillikobo)} a ${row.unit}`
    ) : (
      '—'
    );
  const columns: Column<StockLevelRow>[] = [
    { label: 'Item', title: true, cell: (row) => row.productName },
    {
      label: 'On hand',
      figure: true,
      // INV-05: a count is blind, so its items show no quantity to those who do not approve counts.
      cell: (row) =>
        row.onHandMilli === null ? (
          <Chip tone="wait">Being counted</Chip>
        ) : (
          <>
            {quantity(row.onHandMilli, row.unit)}
            {row.beingCounted ? ' (being counted)' : ''}
          </>
        ),
    },
    // INV-10: goods between stations show at both ends, outside both stations' stock until they arrive.
    ...(rows.some((row) => row.incomingMilli !== '0' || row.outgoingMilli !== '0')
      ? [
          {
            label: 'On the way',
            cell: (row: StockLevelRow) =>
              [
                row.incomingMilli !== '0' ? `${quantity(row.incomingMilli, row.unit)} in` : null,
                row.outgoingMilli !== '0' ? `${quantity(row.outgoingMilli, row.unit)} out` : null,
              ]
                .filter(Boolean)
                .join(', ') || '—',
          },
        ]
      : []),
    // Without supplier.manage the API sends no average: only whether the cost is missing.
    { label: showsCost ? 'Average cost' : 'Cost', figure: showsCost, cell: cost },
    ...(onMovements
      ? [
          {
            label: 'Movements',
            action: true,
            cell: (row: StockLevelRow) =>
              row.onHandMilli === null ? null : (
                <button
                  type="button"
                  className="btn alt"
                  aria-label={`Movements of ${row.productName}`}
                  onClick={() => onMovements(row)}
                >
                  Movements
                </button>
              ),
          },
        ]
      : []),
  ];
  return (
    <>
      <div className="filters item-filters">
        <label className="filter-field grow">
          <span>Find an item</span>
          <input
            className="field"
            type="search"
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
              setOffset(0);
            }}
          />
        </label>
      </div>
      <DataTable
        columns={columns}
        rows={shown}
        rowKey={(row) => row.productId}
        selected={(row) => row.productId === openId}
        empty={
          words
            ? 'No item has that name.'
            : (empty ?? "The station's shop items appear here once they are in the catalogue.")
        }
      />
      {found.length > LEVELS_PAGE ? (
        <div className="pager">
          <span className="muted">
            {`${offset + 1} to ${offset + shown.length} of ${found.length}`}
          </span>
          <button
            type="button"
            className="btn alt"
            disabled={offset === 0}
            onClick={() => setOffset(Math.max(0, offset - LEVELS_PAGE))}
          >
            Previous
          </button>
          <button
            type="button"
            className="btn alt"
            disabled={offset + shown.length >= found.length}
            onClick={() => setOffset(offset + LEVELS_PAGE)}
          >
            Next
          </button>
        </div>
      ) : null}
    </>
  );
}

const LEVELS_PAGE = 50;

/** Millikobo as naira, to the kobo, half-up: the figure only, the average itself is kept exact. */
function perUnit(millikobo: string): string {
  const value = BigInt(millikobo);
  return `₦${formatNaira((value + 500n) / 1000n)}`;
}

/** INV-11: what a supplier charged, from posted receipts, newest first. */
export function SupplierPrices({
  suppliers,
  load,
}: {
  suppliers: readonly SupplierRow[];
  load: (supplierId: string) => Promise<SupplierPriceRow[]>;
}) {
  const [supplierId, setSupplierId] = useState('');
  const [rows, setRows] = useState<SupplierPriceRow[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const choose = (id: string) => {
    setSupplierId(id);
    setRows(null);
    setProblem(null);
    if (id) load(id).then(setRows, (error: unknown) => setProblem(errorText(error)));
  };
  const columns: Column<SupplierPriceRow>[] = [
    { label: 'Received', title: true, cell: (row) => formatLagos(row.receivedAt) },
    { label: 'Station', cell: (row) => row.stationName },
    { label: 'Item', cell: (row) => row.productName },
    { label: 'Unit', cell: (row) => row.unitName },
    { label: 'Unit cost', figure: true, cell: (row) => naira(row.unitCostKobo) },
  ];
  return (
    <Card title="Prices paid" sub="From goods received and in stock. Costs include VAT.">
      <label className="filter-field">
        <span>Supplier</span>
        <select
          className="field"
          value={supplierId}
          onChange={(event) => choose(event.target.value)}
        >
          <option value="">Choose a supplier</option>
          {suppliers.map((each) => (
            <option key={each.id} value={each.id}>
              {each.name}
            </option>
          ))}
        </select>
      </label>
      <Problem text={problem} />
      {rows ? (
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(row) => row.lineId}
          empty="Nothing has been received from this supplier yet."
        />
      ) : null}
    </Card>
  );
}
