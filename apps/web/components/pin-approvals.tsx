// SHF-06, POS-06, POS-08, POS-09 (CTO, 2 Jan 2027): "Approved with your PIN", a manager's own list.
'use client';

import { useState, type FormEvent } from 'react';
import type { PinApprovalItem, PinApprovalKind } from '@dip-ledger/contracts';
import { formatNaira } from '@dip-ledger/domain';
import { formatLagos } from '../lib/time';
import { api } from './api-client';
import { Card, DataTable, LoadError, Loading } from './ui';
import { Outcome, useData } from './useData';

const WHAT: Record<PinApprovalKind, string> = {
  fuel_void: 'Fuel sale voided',
  shop_void: 'Shop sale voided',
  shop_return: 'Shop return',
  shop_discount: 'Discount',
};

export function PinApprovalsTable({
  items,
  onNotMe,
}: {
  items: PinApprovalItem[];
  onNotMe: (item: PinApprovalItem) => void;
}) {
  return (
    <DataTable
      columns={[
        {
          label: 'What',
          title: true,
          cell: (item) => (
            <>
              {WHAT[item.kind]}
              <div className="muted">{item.about}</div>
            </>
          ),
        },
        {
          label: 'Amount',
          figure: true,
          cell: (item) => `₦${formatNaira(BigInt(item.amountKobo))}`,
        },
        { label: 'Who asked', cell: (item) => item.askedByName ?? 'Unknown' },
        { label: 'Station', cell: (item) => `${item.stationName}, ${item.deviceName}` },
        { label: 'When', cell: (item) => formatLagos(item.approvedAt) },
        {
          label: 'Was it you?',
          action: true,
          cell: (item) =>
            item.notMe ? (
              <>
                <strong className="error-text">You said it was not you</strong>
                <div className="muted">
                  {formatLagos(item.notMe.at)}
                  {item.notMe.note ? `: ${item.notMe.note}` : ''}
                </div>
              </>
            ) : (
              <button type="button" className="btn alt" onClick={() => onNotMe(item)}>
                This was not me
              </button>
            ),
        },
      ]}
      rows={items}
      rowKey={(item) => item.id}
      caption="Approved with your PIN"
      empty="Nothing has been approved with your PIN yet."
    />
  );
}

export function NotMeForm({
  item,
  busy = false,
  onSubmit,
  onCancel,
}: {
  item: PinApprovalItem;
  busy?: boolean;
  onSubmit: (note: string) => void;
  onCancel: () => void;
}) {
  const [note, setNote] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit(note.trim());
  };
  return (
    <Card
      className="change-card"
      focus
      title={`This was not me: ${WHAT[item.kind]}, ₦${formatNaira(BigInt(item.amountKobo))}`}
      sub="The owner is told and the record is marked. No money or stock changes by itself, and this cannot be taken back. Change your PIN if somebody may know it."
    >
      <form onSubmit={submit} className="form-row">
        <input
          className="field grow"
          aria-label="Note"
          placeholder="Note for the owner (optional)"
          maxLength={500}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
        <button type="submit" className="btn danger" disabled={busy}>
          Tell the owner
        </button>
        <button type="button" className="btn alt" onClick={onCancel}>
          Cancel
        </button>
      </form>
    </Card>
  );
}

const load = () => api.pinApprovals();

/** The card on "Needs attention": only the signed-in person's own. */
export function PinApprovals() {
  const { data, act, message, loadFailed, reload } = useData(load);
  const [item, setItem] = useState<PinApprovalItem | null>(null);
  const [busy, setBusy] = useState(false);
  const send = async (chosen: PinApprovalItem, note: string) => {
    setBusy(true);
    const sent = await act(
      () => api.notMyApproval(chosen.id, note),
      'The owner is told and the record is marked.',
    );
    setBusy(false);
    if (sent) setItem(null);
  };
  return (
    <>
      <Outcome message={message} />
      {item ? (
        <NotMeForm
          key={item.id}
          item={item}
          busy={busy}
          onSubmit={(note) => void send(item, note)}
          onCancel={() => setItem(null)}
        />
      ) : null}
      <Card
        title="Approved with your PIN"
        sub="Voids, returns and discounts that a station phone says you approved with your PIN, newest first. Look through them now and then."
      >
        {data ? (
          <PinApprovalsTable items={data} onNotMe={setItem} />
        ) : loadFailed ? (
          <LoadError onRetry={reload}>The list could not be loaded.</LoadError>
        ) : (
          <Loading lines={3} label="Loading the list" />
        )}
      </Card>
    </>
  );
}
