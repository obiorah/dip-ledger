'use client';

// INV-10: the Shop stock page's transfers between stations: those on the way here and from here, the send
// form, and a transfer's panel where the receiving station records what arrived. No cost is shown: goods move
// at the sender's average when they left, on the server.
import { useState, type FormEvent } from 'react';
import { formatQuantity, quantityWithUnit } from '@dip-ledger/domain';
import type {
  StockItemOption,
  StockTransferArrivalInput,
  StockTransferInput,
  StockTransferRow,
  StockTransferStatus,
  StockTransferTakeBackInput,
} from '@dip-ledger/contracts';
import { Card, Chip, DataTable, ErrorNote, Panel, type ChipTone, type Column } from './ui';
import { errorText } from './useData';
import {
  NO_TRANSFER,
  TRANSFER_STATUS_LABEL,
  arrivalDiffers,
  arrivalInputOf,
  arrivalQuestions,
  transferInputOf,
  type TransferForm,
} from '../lib/stock-transfers';
import { formatLagos } from '../lib/time';
import { useViewOnly } from './plan-access';

const quantity = (milli: string, unit: string) => quantityWithUnit(BigInt(milli), unit);

const STATUS_TONE: Record<StockTransferStatus, ChipTone> = {
  sent: 'wait',
  received: 'closed',
  received_with_differences: 'stale',
  taken_back: 'back',
};

function Problem({ text }: { text: string | null }) {
  return text ? (
    <ErrorNote>
      <p>{text}</p>
    </ErrorNote>
  ) : null;
}

const itemsOf = (row: StockTransferRow) =>
  row.lines
    .map((line) => `${line.productName} ${quantity(line.quantityMilli, line.unit)}`)
    .join(', ');

export function TransferTable({
  rows,
  stationId,
  onOpen,
  openId,
  empty = 'Shop stock sent to or from this station appears here.',
}: {
  rows: readonly StockTransferRow[];
  stationId: string;
  onOpen: (row: StockTransferRow) => void;
  openId: string | null;
  empty?: string;
}) {
  const viewOnly = useViewOnly();

  const columns: Column<StockTransferRow>[] = [
    {
      label: 'Between',
      title: true,
      cell: (row) =>
        row.toStationId === stationId ? `From ${row.fromStationName}` : `To ${row.toStationName}`,
    },
    { label: 'Items', cell: itemsOf },
    { label: 'Sent', cell: (row) => formatLagos(row.sentAt) },
    {
      label: 'Status',
      cell: (row) => (
        <Chip tone={STATUS_TONE[row.status]}>{TRANSFER_STATUS_LABEL[row.status]}</Chip>
      ),
    },
    {
      label: 'Open',
      action: true,
      cell: (row) => (
        <button type="button" className="btn alt" onClick={() => onOpen(row)}>
          {row.mayReceive && !viewOnly ? 'Record arrival' : 'Open'}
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

/** INV-10: shop stock sent to another station: where, the items in their base units, and a note. */
export function TransferSetup({
  stationId,
  destinations,
  items,
  onSend,
  makeId = () => crypto.randomUUID(),
}: {
  stationId: string;
  destinations: readonly { id: string; name: string }[];
  items: readonly StockItemOption[];
  onSend: (input: StockTransferInput) => Promise<boolean>;
  makeId?: () => string;
}) {
  const [form, setForm] = useState<TransferForm>(
    destinations.length === 1 ? { ...NO_TRANSFER, toStationId: destinations[0]!.id } : NO_TRANSFER,
  );
  const [problem, setProblem] = useState<string | null>(null);
  const unitOf = (productId: string) =>
    items.find((each) => each.id === productId)?.unit ?? 'units';
  const setLine = (index: number, change: Partial<TransferForm['lines'][number]>) =>
    setForm({
      ...form,
      lines: form.lines.map((line, at) => (at === index ? { ...line, ...change } : line)),
    });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    try {
      const input = transferInputOf(stationId, form, unitOf, makeId);
      if (await onSend(input)) setForm({ ...NO_TRANSFER, toStationId: form.toStationId });
    } catch (error) {
      setProblem(errorText(error));
    }
  };
  if (destinations.length === 0)
    return (
      <Card title="Send stock to another station">
        <p className="muted">This business has no other open station to send to.</p>
      </Card>
    );
  return (
    <Card
      title="Send stock to another station"
      sub="The stock leaves this station now and enters the other when its arrival is recorded there."
    >
      <form className="limits" onSubmit={(event) => void submit(event)}>
        <label>
          Send to
          <select
            className="field"
            value={form.toStationId}
            onChange={(event) => setForm({ ...form, toStationId: event.target.value })}
          >
            <option value="">Choose…</option>
            {destinations.map((each) => (
              <option key={each.id} value={each.id}>
                {each.name}
              </option>
            ))}
          </select>
        </label>
        {form.lines.map((line, index) => (
          <div key={index} className="limits">
            <label>
              Item
              <select
                className="field"
                value={line.productId}
                onChange={(event) => setLine(index, { productId: event.target.value })}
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
              {line.productId ? `How many ${unitOf(line.productId)}` : 'How many'}
              <input
                className="field"
                inputMode="decimal"
                value={line.quantity}
                onChange={(event) => setLine(index, { quantity: event.target.value })}
              />
            </label>
          </div>
        ))}
        <div className="actions">
          <button
            type="button"
            className="btn alt"
            onClick={() =>
              setForm({ ...form, lines: [...form.lines, { productId: '', quantity: '' }] })
            }
          >
            Add another item
          </button>
        </div>
        <label>
          Note (optional)
          <input
            className="field"
            maxLength={500}
            value={form.note}
            onChange={(event) => setForm({ ...form, note: event.target.value })}
          />
        </label>
        <Problem text={problem} />
        <div className="actions">
          <button type="submit" className="btn">
            Send the stock
          </button>
        </div>
      </form>
    </Card>
  );
}

/**
 * INV-10 (CTO, 1 Jan 2027): at the sending station, while the stock is on the way, a transfer sent by
 * mistake is taken back, with why. The stock comes back at the cost it left with.
 * TODO(PRD-GAP): the PRD names no way to cancel a transfer.
 */
function TakeBack({
  onTakeBack,
}: {
  onTakeBack: (input: StockTransferTakeBackInput) => Promise<boolean>;
}) {
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    if (!reason.trim()) {
      setProblem('Say why it is taken back.');
      return;
    }
    try {
      await onTakeBack({ reason: reason.trim() });
    } catch (error) {
      setProblem(errorText(error));
    }
  };
  return (
    <form className="limits" onSubmit={(event) => void submit(event)}>
      <h3>Sent by mistake?</h3>
      <p className="sm muted">
        Take it back while it is on the way: the stock returns to this station at the cost it left
        with. Once its arrival is recorded it can no longer be taken back.
      </p>
      <label>
        Why is it taken back?
        <input
          className="field"
          maxLength={500}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      <Problem text={problem} />
      <div className="actions">
        <button type="submit" className="btn alt">
          Take the stock back
        </button>
      </div>
    </form>
  );
}

/** INV-10: one transfer; at the receiving station, the form for what arrived. */
export function TransferPanel({
  transfer,
  onClose,
  onArrive,
  onTakeBack,
  makeId = () => crypto.randomUUID(),
}: {
  transfer: StockTransferRow | null;
  onClose: () => void;
  onArrive: (input: StockTransferArrivalInput) => Promise<boolean>;
  onTakeBack?: (input: StockTransferTakeBackInput) => Promise<boolean>;
  makeId?: () => string;
}) {
  const row = transfer;
  const viewOnly = useViewOnly();
  const [typed, setTyped] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      (row?.lines ?? []).map((line) => [line.id, formatQuantity(BigInt(line.quantityMilli))]),
    ),
  );
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const questions = row ? arrivalQuestions(row, typed) : [];
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    // INV-10 (CTO, 1 Jan): more than was sent, or nothing, is asked about once.
    if (questions.length > 0 && !asking) {
      setAsking(true);
      return;
    }
    try {
      await onArrive(arrivalInputOf(row!, typed, note, makeId));
    } catch (error) {
      setProblem(errorText(error));
    }
  };
  return (
    <Panel
      open={row !== null}
      onClose={onClose}
      title={row ? `${row.fromStationName} to ${row.toStationName}` : 'Transfer'}
      sub={
        row
          ? `Sent ${formatLagos(row.sentAt)}${row.sentByName ? ` by ${row.sentByName}` : ''}`
          : undefined
      }
    >
      {row ? (
        <>
          <p>
            <Chip tone={STATUS_TONE[row.status]}>{TRANSFER_STATUS_LABEL[row.status]}</Chip>
          </p>
          {row.note ? <p>{row.note}</p> : null}
          {row.mayReceive && !viewOnly ? (
            <form className="limits" onSubmit={(event) => void submit(event)}>
              {row.lines.map((line) => (
                <label key={line.id}>
                  {`${line.productName}: sent ${quantity(line.quantityMilli, line.unit)}. How many arrived?`}
                  <input
                    className="field"
                    inputMode="decimal"
                    value={typed[line.id] ?? ''}
                    onChange={(event) => {
                      setTyped({ ...typed, [line.id]: event.target.value });
                      setAsking(false);
                    }}
                  />
                </label>
              ))}
              {arrivalDiffers(row, typed) ? (
                <p className="sm muted">
                  What arrived is not what was sent. The managers of both stations are told.
                </p>
              ) : null}
              <label>
                Note (optional)
                <input
                  className="field"
                  maxLength={500}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                />
              </label>
              <Problem text={problem} />
              {asking && questions.length > 0 ? (
                <div role="alert">
                  {questions.map((question) => (
                    <p key={question}>{question}</p>
                  ))}
                </div>
              ) : null}
              <div className="actions">
                <button type="submit" className="btn">
                  {asking && questions.length > 0
                    ? 'Yes, record what arrived'
                    : 'Save what arrived'}
                </button>
                {asking && questions.length > 0 ? (
                  <button type="button" className="btn alt" onClick={() => setAsking(false)}>
                    Change the figures
                  </button>
                ) : null}
              </div>
            </form>
          ) : (
            <>
              <ul>
                {row.lines.map((line) => (
                  <li key={line.id}>
                    {`${line.productName}: sent ${quantity(line.quantityMilli, line.unit)}`}
                    {line.receivedMilli !== null
                      ? `, arrived ${quantity(line.receivedMilli, line.unit)}`
                      : ''}
                  </li>
                ))}
              </ul>
              {row.arrivedAt ? (
                <p className="sm muted">
                  {`Arrived ${formatLagos(row.arrivedAt)}${row.receivedByName ? `, recorded by ${row.receivedByName}` : ''}`}
                  {row.arrivalNote ? `: ${row.arrivalNote}` : '.'}
                </p>
              ) : row.takenBackAt ? (
                <p className="sm muted">
                  {`Taken back ${formatLagos(row.takenBackAt)}${row.takenBackByName ? ` by ${row.takenBackByName}` : ''}: ${row.takeBackReason ?? ''}. The stock is back at ${row.fromStationName}.`}
                </p>
              ) : (
                <p className="sm muted">
                  On the way: out of the sender&apos;s stock, not yet in the receiver&apos;s. The
                  receiving station records its arrival.
                </p>
              )}
            </>
          )}
          {row.mayTakeBack && onTakeBack && !viewOnly ? <TakeBack onTakeBack={onTakeBack} /> : null}
        </>
      ) : null}
    </Panel>
  );
}

/** INV-10 (CTO, 29 Dec): goods on the way to the station, shown where it counts so nobody counts them. */
export function OnTheWayHere({
  rows,
  stationId,
}: {
  rows: readonly StockTransferRow[];
  stationId: string;
}) {
  const coming = rows.filter((row) => row.status === 'sent' && row.toStationId === stationId);
  if (coming.length === 0) return null;
  return (
    <Card
      title="On the way here"
      sub="Sent from another station and not arrived. Do not count them: if they are here, record their arrival first."
    >
      <ul>
        {coming.map((row) => (
          <li key={row.id}>{`From ${row.fromStationName}: ${itemsOf(row)}`}</li>
        ))}
      </ul>
    </Card>
  );
}
