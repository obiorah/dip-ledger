'use client';

// INV-06, INV-07, ROLE-03: the Shop stock page's write-offs: the list, the form, a write-off's panel where
// an approver decides it, and the station's adjustment limit (set by an owner only).
import { useState, type FormEvent } from 'react';
import { formatNaira, quantityWithUnit } from '@dip-ledger/domain';
import {
  WRITE_OFF_REASONS,
  type DocumentItem,
  type StockAdjustmentLimitRow,
  type StockItemOption,
  type StockWriteOffInput,
  type StockWriteOffRow,
  type StockWriteOffStatus,
  type WriteOffReasonCode,
} from '@dip-ledger/contracts';
import { api } from './api-client';
import { PhotoGallery } from './shift-photos';
import { Card, Chip, DataTable, ErrorNote, Loading, Panel, type ChipTone, type Column } from './ui';
import { errorText } from './useData';
import {
  NO_WRITE_OFF,
  WRITE_OFF_REASON_LABEL,
  WRITE_OFF_STATUS_LABEL,
  limitKoboOf,
  writeOffInputOf,
  type WriteOffForm,
} from '../lib/stock-write-offs';
import { formatLagos } from '../lib/time';
import { useViewOnly } from './plan-access';

const naira = (kobo: string) => `₦${formatNaira(BigInt(kobo))}`;
const quantity = (milli: string, unit: string) => quantityWithUnit(BigInt(milli), unit);

const STATUS_TONE: Record<StockWriteOffStatus, ChipTone> = {
  pending_approval: 'wait',
  posted: 'closed',
  rejected: 'stale',
};

function Problem({ text }: { text: string | null }) {
  return text ? (
    <ErrorNote>
      <p>{text}</p>
    </ErrorNote>
  ) : null;
}

function Value({ row }: { row: StockWriteOffRow }) {
  return row.costMissing ? (
    <Chip tone="wait">Cost missing</Chip>
  ) : row.valueKobo !== null ? (
    <>{naira(row.valueKobo)}</>
  ) : (
    <>—</>
  );
}

export function WriteOffTable({
  rows,
  onOpen,
  openId,
  empty = 'Goods written off at this station appear here.',
}: {
  rows: readonly StockWriteOffRow[];
  onOpen: (row: StockWriteOffRow) => void;
  openId: string | null;
  empty?: string;
}) {
  const columns: Column<StockWriteOffRow>[] = [
    { label: 'Item', title: true, cell: (row) => row.productName },
    { label: 'Quantity', figure: true, cell: (row) => quantity(row.quantityMilli, row.unit) },
    {
      label: 'Why',
      cell: (row) =>
        row.fromReturn ? 'Returned damaged at the till' : WRITE_OFF_REASON_LABEL[row.reason],
    },
    { label: 'Asked for', cell: (row) => formatLagos(row.requestedAt) },
    {
      label: 'Status',
      cell: (row) => (
        <Chip tone={STATUS_TONE[row.status]}>{WRITE_OFF_STATUS_LABEL[row.status]}</Chip>
      ),
    },
    // BR-MRT-01: the server sends the value with supplier.manage only; "Cost missing" shows to all.
    ...(rows.some((row) => row.valueKobo !== null || row.costMissing)
      ? [{ label: 'Value', figure: true, cell: (row: StockWriteOffRow) => <Value row={row} /> }]
      : []),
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

/** INV-07: goods are written off: the item, how many in its base unit, why, and a note. */
export function WriteOffSetup({
  stationId,
  items,
  limit,
  onRequest,
  makeId = () => crypto.randomUUID(),
}: {
  stationId: string;
  items: readonly StockItemOption[];
  limit: StockAdjustmentLimitRow | null;
  onRequest: (input: StockWriteOffInput) => Promise<boolean>;
  makeId?: () => string;
}) {
  const [form, setForm] = useState<WriteOffForm>(NO_WRITE_OFF);
  const [problem, setProblem] = useState<string | null>(null);
  const set = (change: Partial<WriteOffForm>) => setForm({ ...form, ...change });
  const item = items.find((each) => each.id === form.productId) ?? null;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    try {
      const input = writeOffInputOf(stationId, form, item?.unit ?? 'units', makeId);
      if (await onRequest(input)) setForm(NO_WRITE_OFF);
    } catch (error) {
      setProblem(errorText(error));
    }
  };
  return (
    <Card
      title="Write off goods"
      sub={`Theft, an item without a cost, or goods worth more than ${
        limit ? naira(limit.limitKobo) : 'the station’s limit'
      } wait for approval; the rest leave stock at once.`}
    >
      <form className="limits" onSubmit={(event) => void submit(event)}>
        <label>
          Item
          <select
            className="field"
            value={form.productId}
            onChange={(event) => set({ productId: event.target.value })}
          >
            <option value="">Choose…</option>
            {items.map((each) => (
              <option key={each.id} value={each.id}>
                {each.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {item ? `How many ${item.unit}` : 'How many'}
          <input
            className="field"
            inputMode="decimal"
            value={form.quantity}
            onChange={(event) => set({ quantity: event.target.value })}
          />
        </label>
        <label>
          Why
          <select
            className="field"
            value={form.reason}
            onChange={(event) => set({ reason: event.target.value as WriteOffReasonCode | '' })}
          >
            <option value="">Choose…</option>
            {WRITE_OFF_REASONS.map((each) => (
              <option key={each} value={each}>
                {WRITE_OFF_REASON_LABEL[each]}
              </option>
            ))}
          </select>
        </label>
        <label>
          {form.reason === 'other' ? 'What happened' : 'Note (optional)'}
          <input
            className="field"
            value={form.note}
            onChange={(event) => set({ note: event.target.value })}
          />
        </label>
        <Problem text={problem} />
        <div className="actions">
          <button type="submit" className="btn">
            Write off
          </button>
        </div>
      </form>
    </Card>
  );
}

/** INV-07, ROLE-03: one write-off; an approver who did not ask for it approves or rejects it. */
/** INV-07: the photo of the goods taken on the phone, loaded only when asked for. */
function GoodsPhoto({ writeOff }: { writeOff: StockWriteOffRow }) {
  const [state, setState] = useState<
    | { kind: 'closed' }
    | { kind: 'loading' }
    | { kind: 'failed'; text: string }
    | { kind: 'shown'; photos: DocumentItem[] }
  >({ kind: 'closed' });
  const load = async () => {
    setState({ kind: 'loading' });
    try {
      const list = await api.documents('write_off_photo', writeOff.id);
      setState({ kind: 'shown', photos: list.documents });
    } catch (failure) {
      setState({ kind: 'failed', text: errorText(failure) });
    }
  };
  if (state.kind === 'closed')
    return (
      <p>
        <button type="button" className="btn alt" onClick={load}>
          See the photo
        </button>
      </p>
    );
  if (state.kind === 'loading') return <Loading lines={1} label="Loading the photo" />;
  if (state.kind === 'failed')
    return (
      <ErrorNote>
        <p>{state.text}</p>
        <button type="button" className="btn alt" onClick={load}>
          Try again
        </button>
      </ErrorNote>
    );
  return (
    <PhotoGallery
      photos={state.photos.map((item) => ({ item, caption: `Photo, ${writeOff.productName}` }))}
    />
  );
}

export function WriteOffPanel({
  writeOff,
  onClose,
  onDecide,
}: {
  writeOff: StockWriteOffRow | null;
  onClose: () => void;
  onDecide: (decision: 'approve' | 'reject', note: string) => Promise<boolean>;
}) {
  const viewOnly = useViewOnly();

  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const row = writeOff;
  return (
    <Panel
      open={row !== null}
      onClose={onClose}
      title={row ? `Write-off: ${row.productName}` : 'Write-off'}
      sub={
        row
          ? `${row.stationName} · asked for ${formatLagos(row.requestedAt)}${row.requestedByName ? ` by ${row.requestedByName}` : ''}`
          : undefined
      }
    >
      {row ? (
        <>
          <p>
            <Chip tone={STATUS_TONE[row.status]}>{WRITE_OFF_STATUS_LABEL[row.status]}</Chip>{' '}
            {`${quantity(row.quantityMilli, row.unit)}, ${
              row.fromReturn
                ? 'returned damaged at the till'
                : WRITE_OFF_REASON_LABEL[row.reason].toLowerCase()
            }.`}
          </p>
          {row.note ? <p>{row.note}</p> : null}
          {row.photoId ? <GoodsPhoto key={row.id} writeOff={row} /> : null}
          {row.fromReturn ? (
            <p className="sm muted">
              It never came back into stock, so approving it takes nothing off the shelves.
            </p>
          ) : null}
          {row.valueKobo !== null || row.costMissing ? (
            <p>
              Value at the average cost when asked for: <Value row={row} />
            </p>
          ) : null}
          {row.decidedAt ? (
            <p className="sm muted">
              {row.status === 'rejected' ? 'Rejected' : 'Approved'} {formatLagos(row.decidedAt)}
              {row.decidedByName ? ` by ${row.decidedByName}` : ''}
              {row.decisionNote ? `: ${row.decisionNote}` : '.'}
            </p>
          ) : null}
          <Problem text={problem} />
          {row.status === 'pending_approval' && row.mayDecide && !viewOnly ? (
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
                  Approve: take it off stock
                </button>
                <button
                  type="button"
                  className="btn danger"
                  onClick={() => {
                    setProblem(null);
                    if (!note.trim()) {
                      setProblem('Say why the write-off is rejected.');
                      return;
                    }
                    void onDecide('reject', note.trim());
                  }}
                >
                  Reject: stock stays as it is
                </button>
              </div>
            </form>
          ) : row.status === 'pending_approval' ? (
            <p className="sm muted">
              Someone who did not ask for it, and may approve this much, decides it.
            </p>
          ) : null}
        </>
      ) : null}
    </Panel>
  );
}

/**
 * INV-06, INV-07 (CTO, 29 Dec): the station's adjustment limit for counts and write-offs. An owner changes
 * it (audited); approvers see it. The limit in force when a count or write-off is submitted decides it.
 */
export function AdjustmentLimitCard({
  limit,
  mayChange,
  onChange,
}: {
  limit: StockAdjustmentLimitRow;
  mayChange: boolean;
  onChange: (limitKobo: string) => Promise<boolean>;
}) {
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    try {
      if (await onChange(limitKoboOf(text))) setText('');
    } catch (error) {
      setProblem(errorText(error));
    }
  };
  return (
    <Card
      title="Adjustment limit"
      sub="Counts and write-offs worth more than this wait for approval; a manager approves up to it."
    >
      <p>
        {naira(limit.limitKobo)}{' '}
        {limit.set
          ? `set ${limit.effectiveFrom ? formatLagos(limit.effectiveFrom) : ''}${limit.setByName ? ` by ${limit.setByName}` : ''}.`
          : '(the standard limit).'}
      </p>
      {mayChange ? (
        <form className="limits" onSubmit={(event) => void submit(event)}>
          <label>
            New limit, naira
            <input
              className="field"
              inputMode="decimal"
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          <Problem text={problem} />
          <div className="actions">
            <button type="submit" className="btn">
              Change the limit
            </button>
          </div>
        </form>
      ) : null}
    </Card>
  );
}
