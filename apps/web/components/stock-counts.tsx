'use client';

// INV-05, INV-06, BR-MRT-05: the Shop stock page's counts: the list, the start form, and a count's panel
// where figures are typed or scanned, submitted and decided.
import { useMemo, useState, type FormEvent } from 'react';
import { formatNaira, quantityWithUnit } from '@dip-ledger/domain';
import type {
  StockCountDetail,
  StockCountEntryInput,
  StockCountItemRow,
  StockCountRow,
  StockCountStatus,
  StockItemOption,
} from '@dip-ledger/contracts';
import { Card, Chip, DataTable, ErrorNote, Panel, type ChipTone, type Column } from './ui';
import { errorText } from './useData';
import {
  COUNT_STATUS_LABEL,
  ITEM_STATE_LABEL,
  NO_COUNT,
  countEntriesOf,
  countStartInputOf,
  itemByCode,
  notCountedItems,
  takesFigure,
  type CountStartForm,
  type Typed,
} from '../lib/stock-counts';
import { formatLagos } from '../lib/time';
import { OverlapWarning } from './stock-overlaps';
import { useViewOnly } from './plan-access';

const naira = (kobo: string) => `₦${formatNaira(BigInt(kobo))}`;
const quantity = (milli: string, unit: string) => quantityWithUnit(BigInt(milli), unit);
const signed = (milli: string, unit: string) =>
  `${BigInt(milli) > 0n ? '+' : ''}${quantity(milli, unit)}`;

const STATUS_TONE: Record<StockCountStatus, ChipTone> = {
  open: 'open',
  pending_approval: 'wait',
  posted: 'closed',
  rejected: 'stale',
  cancelled: 'stale',
};
const STATE_TONE: Record<StockCountItemRow['state'], ChipTone> = {
  not_counted: 'plain',
  second_count: 'wait',
  recount: 'back',
  ready: 'closed',
};

function Problem({ text }: { text: string | null }) {
  return text ? (
    <ErrorNote>
      <p>{text}</p>
    </ErrorNote>
  ) : null;
}

const what = (row: StockCountRow) =>
  row.opening
    ? 'Opening stock'
    : row.kind === 'full'
      ? 'Full count'
      : row.categoryName
        ? `Cycle count: ${row.categoryName}`
        : 'Cycle count: chosen items';

export function CountTable({
  rows,
  onOpen,
  openId,
  empty = 'Counts started at this station appear here.',
}: {
  rows: readonly StockCountRow[];
  onOpen: (row: StockCountRow) => void;
  openId: string | null;
  empty?: string;
}) {
  const columns: Column<StockCountRow>[] = [
    { label: 'Count', title: true, cell: what },
    { label: 'Started', cell: (row) => formatLagos(row.startedAt) },
    {
      label: 'Status',
      cell: (row) => <Chip tone={STATUS_TONE[row.status]}>{COUNT_STATUS_LABEL[row.status]}</Chip>,
    },
    { label: 'Counted', figure: true, cell: (row) => `${row.countedCount} of ${row.itemCount}` },
    {
      label: 'Differences',
      figure: true,
      cell: (row) =>
        row.costMissing ? (
          <Chip tone="wait">Cost missing</Chip>
        ) : row.valueKobo !== null ? (
          naira(row.valueKobo)
        ) : (
          '—'
        ),
    },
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

/** INV-05: a count starts: every shop item, a category's, or chosen items; opening stock is a full count. */
export function CountSetup({
  stationId,
  categories,
  items,
  onStart,
}: {
  stationId: string;
  categories: readonly { id: string; name: string }[];
  items: readonly StockItemOption[];
  onStart: (input: ReturnType<typeof countStartInputOf>) => Promise<boolean>;
}) {
  const [form, setForm] = useState<CountStartForm>(NO_COUNT);
  const [find, setFind] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const set = (change: Partial<CountStartForm>) => setForm({ ...form, ...change });
  const words = find.trim().toLowerCase();
  const matches = words
    ? items
        .filter(
          (item) => item.name.toLowerCase().includes(words) && !form.productIds.includes(item.id),
        )
        .slice(0, 8)
    : [];
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    try {
      if (await onStart(countStartInputOf(stationId, form))) setForm(NO_COUNT);
    } catch (error) {
      setProblem(errorText(error));
    }
  };
  return (
    <Card title="Start a count" sub="Each person counts blind: nobody sees what the books say.">
      <form className="limits" onSubmit={(event) => void submit(event)}>
        <fieldset className="choices count-scope">
          <legend>What to count</legend>
          {(
            [
              ['full', 'Every shop item'],
              ['category', 'One category'],
              ['items', 'Chosen items'],
            ] as const
          ).map(([value, label]) => (
            <label key={value} className="tick">
              <input
                type="radio"
                name="count-scope"
                checked={form.scope === value}
                onChange={() => set({ scope: value })}
              />{' '}
              {label}
            </label>
          ))}
        </fieldset>
        {form.scope === 'full' ? (
          <label className="tick">
            <input
              type="checkbox"
              checked={form.opening}
              onChange={(event) => set({ opening: event.target.checked })}
            />{' '}
            Opening stock: the station&apos;s first stock, with the cost of each item
          </label>
        ) : null}
        {form.scope === 'category' ? (
          <label>
            Category
            <select
              className="field"
              value={form.categoryId}
              onChange={(event) => set({ categoryId: event.target.value })}
            >
              <option value="">Choose…</option>
              {categories.map((each) => (
                <option key={each.id} value={each.id}>
                  {each.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {form.scope === 'items' ? (
          <>
            <label>
              Find an item
              <input
                className="field"
                type="search"
                value={find}
                onChange={(event) => setFind(event.target.value)}
              />
            </label>
            {matches.length > 0 ? (
              <div className="actions">
                {matches.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="btn alt"
                    onClick={() => {
                      set({ productIds: [...form.productIds, item.id] });
                      setFind('');
                    }}
                  >
                    Add {item.name}
                  </button>
                ))}
              </div>
            ) : null}
            {form.productIds.length > 0 ? (
              <ul className="choices">
                {form.productIds.map((id) => (
                  <li key={id}>
                    {items.find((item) => item.id === id)?.name ?? id}{' '}
                    <button
                      type="button"
                      className="btn alt"
                      onClick={() =>
                        set({ productIds: form.productIds.filter((each) => each !== id) })
                      }
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        ) : null}
        <label className="tick">
          <input
            type="checkbox"
            checked={form.doubleCount}
            onChange={(event) => set({ doubleCount: event.target.checked })}
          />{' '}
          Double count: two people count each item
        </label>
        <label className="tick">
          <input
            type="checkbox"
            checked={form.recountDifferences}
            onChange={(event) => set({ recountDifferences: event.target.checked })}
          />{' '}
          Count again any item that differs from the books
        </label>
        <label>
          Note (optional)
          <input
            className="field"
            value={form.note}
            onChange={(event) => set({ note: event.target.value })}
          />
        </label>
        <Problem text={problem} />
        <div className="actions">
          <button type="submit" className="btn">
            Start the count
          </button>
        </div>
      </form>
    </Card>
  );
}

const PAGE = 50;

/**
 * INV-05, INV-06: one count. While it is open, the person types or scans what they counted, seeing only
 * their own figures; then it is submitted. Once submitted, the figures, the books and the differences,
 * and for a decider, approve or reject.
 */
export function CountPanel({
  count,
  mayCount,
  onClose,
  onEnter,
  onSubmit,
  onDecide,
  onCancel,
  makeId = () => crypto.randomUUID(),
}: {
  count: StockCountDetail | null;
  mayCount: boolean;
  onClose: () => void;
  onEnter: (entries: StockCountEntryInput[]) => Promise<boolean>;
  onSubmit: () => Promise<boolean>;
  onDecide: (decision: 'approve' | 'reject', note: string) => Promise<boolean>;
  onCancel: (reason: string) => Promise<boolean>;
  makeId?: () => string;
}) {
  const viewOnly = useViewOnly();

  const [typed, setTyped] = useState<Record<string, Typed>>({});
  const [find, setFind] = useState('');
  const [scan, setScan] = useState('');
  const [offset, setOffset] = useState(0);
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const open = count?.status === 'open';
  const words = find.trim().toLowerCase();
  const found = useMemo(
    () =>
      (count?.items ?? []).filter(
        (item) =>
          (!words || item.productName.toLowerCase().includes(words)) &&
          (open || item.countedMilli !== null),
      ),
    [count, words, open],
  );
  const shown = found.slice(offset, offset + PAGE);
  const typedCount = Object.values(typed).filter((each) => each.quantity.trim()).length;
  // INV-05 (CTO, 29 Dec): an item nobody counted keeps its stock; say how many before finishing, and list
  // them in the count once it is done.
  const notCounted = notCountedItems(count);

  const type = (productId: string, change: Partial<Typed>) =>
    setTyped({ ...typed, [productId]: { quantity: '', cost: '', ...typed[productId], ...change } });
  const save = async () => {
    setProblem(null);
    try {
      if (await onEnter(countEntriesOf(count!, typed, makeId))) setTyped({});
    } catch (error) {
      setProblem(errorText(error));
    }
  };
  const scanned = (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    const item = itemByCode(count?.items ?? [], scan);
    if (!item) {
      setProblem('No item of this count has that barcode.');
      return;
    }
    // One more of the scanned item, on top of what is typed for it.
    const now = typed[item.productId]?.quantity.trim() ?? '';
    const whole = /^\d+$/.test(now) ? Number(now) : 0;
    type(item.productId, { quantity: String(whole + 1) });
    setFind(item.productName);
    setOffset(0);
    setScan('');
  };

  const openColumns: Column<StockCountItemRow>[] = [
    { label: 'Item', title: true, cell: (item) => item.productName },
    {
      label: 'Where it stands',
      cell: (item) => (
        <>
          <Chip tone={STATE_TONE[item.state]}>
            {item.state === 'second_count' && item.mine.length > 0
              ? 'Waits for the second counter'
              : ITEM_STATE_LABEL[item.state]}
          </Chip>
          {/* INV-04, INV-05: goods waiting for approval are not in stock; the count stays blind. */}
          {BigInt(item.waitingMilli) > 0n ? (
            <p className="sm">
              {`${quantity(item.waitingMilli, item.unit)} are waiting for approval. Do not count them.`}
            </p>
          ) : null}
        </>
      ),
    },
    {
      label: 'Your figure',
      figure: true,
      cell: (item) => {
        const last = item.mine[item.mine.length - 1];
        return last ? quantity(last.countedMilli, item.unit) : '—';
      },
    },
    {
      label: 'Counted now',
      cell: (item) =>
        mayCount && takesFigure(item) ? (
          <input
            className="field count-figure"
            inputMode="decimal"
            aria-label={`${item.productName}, in ${item.unit}`}
            placeholder={item.unit}
            value={typed[item.productId]?.quantity ?? ''}
            onChange={(event) => type(item.productId, { quantity: event.target.value })}
          />
        ) : (
          '—'
        ),
    },
    ...(count?.opening
      ? [
          {
            label: 'Cost of one, ₦',
            cell: (item: StockCountItemRow) =>
              mayCount && takesFigure(item) ? (
                <input
                  className="field count-figure"
                  inputMode="decimal"
                  aria-label={`Cost of one ${item.unit} of ${item.productName}, with VAT`}
                  value={typed[item.productId]?.cost ?? ''}
                  onChange={(event) => type(item.productId, { cost: event.target.value })}
                />
              ) : (
                '—'
              ),
          },
        ]
      : []),
  ];
  const doneColumns: Column<StockCountItemRow>[] = [
    { label: 'Item', title: true, cell: (item) => item.productName },
    {
      label: 'Counted',
      figure: true,
      cell: (item) => (item.countedMilli ? quantity(item.countedMilli, item.unit) : '—'),
    },
    {
      label: 'Books',
      figure: true,
      cell: (item) => (item.systemMilli ? quantity(item.systemMilli, item.unit) : '—'),
    },
    {
      label: 'Difference',
      figure: true,
      cell: (item) => (item.differenceMilli ? signed(item.differenceMilli, item.unit) : '—'),
    },
    {
      label: 'Value',
      figure: true,
      cell: (item) =>
        item.costMissing ? (
          <Chip tone="wait">Cost missing</Chip>
        ) : item.valueKobo !== null ? (
          naira(item.valueKobo)
        ) : (
          '—'
        ),
    },
    // INV-06 (CTO, 29 Dec): on an opening count, whoever may see averages sees each cost typed beside the
    // item's average, to judge it before approving. The server sends both with supplier.manage only.
    ...(count?.opening &&
    count.items.some((item) => item.typedCostKobo !== null || item.averageKobo !== null)
      ? [
          {
            label: 'Cost typed, one',
            figure: true,
            cell: (item: StockCountItemRow) =>
              item.typedCostKobo !== null ? naira(item.typedCostKobo) : '—',
          },
          ...(count.status === 'posted'
            ? []
            : [
                {
                  label: 'Average now, one',
                  figure: true,
                  cell: (item: StockCountItemRow) =>
                    item.averageKobo !== null ? naira(item.averageKobo) : 'Never received',
                },
              ]),
        ]
      : []),
  ];

  return (
    <Panel
      open={count !== null}
      onClose={onClose}
      title={count ? what(count) : 'Stock count'}
      sub={
        count
          ? `${count.stationName} · started ${formatLagos(count.startedAt)}${count.startedByName ? ` by ${count.startedByName}` : ''}`
          : undefined
      }
    >
      {count ? (
        <>
          <p>
            <Chip tone={STATUS_TONE[count.status]}>{COUNT_STATUS_LABEL[count.status]}</Chip>{' '}
            {`${count.countedCount} of ${count.itemCount} items counted.`}
            {count.doubleCount ? ' Two people count each item.' : null}
            {count.recountDifferences ? ' Items that differ are counted again.' : null}
          </p>
          {count.note ? <p>{count.note}</p> : null}
          {count.status === 'pending_approval' && count.mayDecide ? (
            <OverlapWarning overlaps={count.overlaps} approving="count" />
          ) : null}
          {open ? (
            <p className="sm muted">
              You see only your own figures. Type what is on the shelf now; typing again replaces
              your figure.{count.opening ? ' Costs include VAT.' : ''} An item nobody counts keeps
              its stock.
            </p>
          ) : null}
          {count.status === 'pending_approval' ? (
            <p className="sm">
              {count.opening
                ? 'An opening count always waits for approval. A manager may approve it within ₦20,000 and with every cost known; otherwise an owner or accountant decides.'
                : count.costMissing
                  ? 'An item has no cost yet, so the count waits for approval by an owner or accountant.'
                  : `The differences come to ${count.valueKobo ? naira(count.valueKobo) : 'more than the limit'} without their signs: above ₦20,000, the count waits for approval.`}
            </p>
          ) : null}
          <div className="filters item-filters">
            {open && mayCount ? (
              <form className="filter-field" onSubmit={scanned}>
                <span>Scan a barcode</span>
                <input
                  className="field"
                  aria-label="Scan a barcode"
                  value={scan}
                  onChange={(event) => setScan(event.target.value)}
                />
              </form>
            ) : null}
            <label className="filter-field grow">
              <span>Find an item</span>
              <input
                className="field"
                type="search"
                value={find}
                onChange={(event) => {
                  setFind(event.target.value);
                  setOffset(0);
                }}
              />
            </label>
          </div>
          <DataTable
            columns={open ? openColumns : doneColumns}
            rows={shown}
            rowKey={(item) => item.productId}
            empty={words ? 'No item has that name.' : 'No item was counted.'}
          />
          {found.length > PAGE ? (
            <div className="pager">
              <span className="muted">
                {`${offset + 1} to ${offset + shown.length} of ${found.length}`}
              </span>
              <button
                type="button"
                className="btn alt"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - PAGE))}
              >
                Previous
              </button>
              <button
                type="button"
                className="btn alt"
                disabled={offset + shown.length >= found.length}
                onClick={() => setOffset(offset + PAGE)}
              >
                Next
              </button>
            </div>
          ) : null}
          {count.status === 'posted' && notCounted.length > 0 ? (
            <p className="sm">
              {`Not counted, so they kept their stock (${notCounted.length}): ${notCounted
                .map((item) => item.productName)
                .join(', ')}.`}
            </p>
          ) : null}
          {count.decidedAt && count.status !== 'cancelled' ? (
            <p className="sm muted">
              {count.status === 'rejected' ? 'Rejected' : 'Approved'} {formatLagos(count.decidedAt)}
              {count.decidedByName ? ` by ${count.decidedByName}` : ''}
              {count.decisionNote ? `: ${count.decisionNote}` : '.'}
            </p>
          ) : null}
          {count.status === 'cancelled' ? (
            <p className="sm muted">
              Cancelled{count.decidedAt ? ` ${formatLagos(count.decidedAt)}` : ''}
              {count.decidedByName ? ` by ${count.decidedByName}` : ''}: {count.decisionNote}
            </p>
          ) : null}
          <Problem text={problem} />
          {open && mayCount ? (
            cancelling ? (
              <form
                className="limits"
                onSubmit={(event) => {
                  event.preventDefault();
                  setProblem(null);
                  if (!reason.trim()) {
                    setProblem('Say why the count is cancelled.');
                    return;
                  }
                  void onCancel(reason.trim());
                }}
              >
                <p className="sm muted">Nothing this count found goes into stock.</p>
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
                    Cancel the count
                  </button>
                  <button type="button" className="btn alt" onClick={() => setCancelling(false)}>
                    Keep counting
                  </button>
                </div>
              </form>
            ) : finishing ? (
              <div className="limits">
                <p className="sm">
                  {`${notCounted.length} of ${count.itemCount} ${count.itemCount === 1 ? 'item was' : 'items were'} not counted. They keep the stock the books show: ${notCounted
                    .slice(0, 20)
                    .map((item) => item.productName)
                    .join(
                      ', ',
                    )}${notCounted.length > 20 ? `, and ${notCounted.length - 20} more` : ''}.`}
                </p>
                <div className="actions">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setFinishing(false);
                      void onSubmit();
                    }}
                  >
                    Finish anyway
                  </button>
                  <button type="button" className="btn alt" onClick={() => setFinishing(false)}>
                    Keep counting
                  </button>
                </div>
              </div>
            ) : (
              <div className="actions">
                <button
                  type="button"
                  className="btn"
                  disabled={typedCount === 0}
                  onClick={() => void save()}
                >
                  {typedCount > 0
                    ? `Save ${typedCount} ${typedCount === 1 ? 'figure' : 'figures'}`
                    : 'Save figures'}
                </button>
                <button
                  type="button"
                  className="btn alt"
                  disabled={typedCount > 0}
                  onClick={() => (notCounted.length > 0 ? setFinishing(true) : void onSubmit())}
                >
                  Finish counting
                </button>
                <button type="button" className="btn alt" onClick={() => setCancelling(true)}>
                  Cancel the count…
                </button>
              </div>
            )
          ) : null}
          {count.status === 'pending_approval' && count.mayDecide && !viewOnly ? (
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
                  Approve: post the differences
                </button>
                <button
                  type="button"
                  className="btn danger"
                  onClick={() => {
                    setProblem(null);
                    if (!note.trim()) {
                      setProblem('Say why the count is rejected.');
                      return;
                    }
                    void onDecide('reject', note.trim());
                  }}
                >
                  Reject: stock stays as it is
                </button>
              </div>
            </form>
          ) : count.status === 'pending_approval' ? (
            <p className="sm muted">
              Someone who did not take part, and may approve this much, decides it.
            </p>
          ) : null}
        </>
      ) : null}
    </Panel>
  );
}
