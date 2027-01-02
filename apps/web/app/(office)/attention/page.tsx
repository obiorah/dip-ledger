'use client';

import { PageHead } from '../../../components/PageHead';
import { useEffect, useState } from 'react';
import type { AttentionItem } from '../../../lib/api';
import { can } from '../../../lib/session';
import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import {
  AttentionTable,
  DealtForm,
  DecisionForm,
  mayMarkDealt,
  moreText,
} from '../../../components/attention';
import { PinApprovals } from '../../../components/pin-approvals';
import { Card, ErrorNote, LoadError, Loading, Switch, Toast } from '../../../components/ui';

type View = 'open' | 'dealt';

/**
 * DEV-09 (CTO decision, 18 Dec 2026): uploads from station devices that the server held for a
 * manager or refused, at the stations the user manages. A held one is approved or refused here.
 * Nothing a device sends is dropped silently.
 * DEV-09 (CTO, 28 Dec 2026): a refused or flagged entry is marked dealt with, one or several at once,
 * and leaves the open list; the filter Dealt with shows them again.
 * TODO(PRD-GAP): DEV-09 is silent on clearing refused entries; this is the CTO's default.
 * TODO(DEV-09): push notifications to station managers come later; this page is the notice for now.
 */
export default function AttentionPage() {
  const { me } = useOffice();
  const [view, setView] = useState<View>('open');
  const [items, setItems] = useState<AttentionItem[] | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [deciding, setDeciding] = useState<{
    item: AttentionItem;
    decision: 'approve' | 'refuse';
  } | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [marking, setMarking] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  // Section 9: Try again loads the list again; each success shows its message anew.
  const [attempt, setAttempt] = useState(0);
  const [seq, setSeq] = useState(0);

  const load = async (which: View) => {
    const [list, summary] = await Promise.all([
      api.syncAttention(which),
      which === 'open' ? api.syncAttentionSummary() : Promise.resolve(null),
    ]);
    return { list, open: summary?.open ?? null };
  };

  useEffect(() => {
    let live = true;
    load(view)
      .then((result) => {
        if (!live) return;
        setItems(result.list);
        setOpen(result.open);
      })
      .catch((error: unknown) => {
        if (live) setMessage({ kind: 'error', text: textOf(error, 'Could not load the list.') });
      });
    return () => {
      live = false;
    };
  }, [attempt, view]);

  const reload = async () => {
    try {
      const result = await load(view);
      setItems(result.list);
      setOpen(result.open);
    } catch {
      // The message already says what happened; the old list stays.
    }
  };

  const decide = async (reason: string) => {
    if (!deciding) return;
    const { item, decision } = deciding;
    setBusy(true);
    setMessage(null);
    try {
      await (decision === 'approve'
        ? api.approveHeld(item.id, reason)
        : api.refuseHeld(item.id, reason));
      setSeq((n) => n + 1);
      setMessage({
        kind: 'ok',
        text: decision === 'approve' ? 'Approved and applied.' : 'Refused. The reason is saved.',
      });
    } catch (error) {
      setMessage({ kind: 'error', text: textOf(error, 'Could not save the decision.') });
    }
    setDeciding(null);
    setBusy(false);
    // Also after a refusal: someone else may have decided it first.
    await reload();
  };

  const markDealt = async (note: string) => {
    if (!marking) return;
    setBusy(true);
    setMessage(null);
    try {
      const { dealt } = await api.markDealt(marking, note);
      setSeq((n) => n + 1);
      setMessage({
        kind: 'ok',
        text:
          dealt === 1 ? 'Marked 1 entry as dealt with.' : `Marked ${dealt} entries as dealt with.`,
      });
      setChosen(new Set());
    } catch (error) {
      setMessage({ kind: 'error', text: textOf(error, 'Could not mark them as dealt with.') });
    }
    setMarking(null);
    setBusy(false);
    await reload();
  };

  const markable = (items ?? []).filter(
    (item) => mayMarkDealt(item) && can(me, 'sync.attention.decide', item.stationId),
  );
  const choose = (item: AttentionItem, on: boolean) =>
    setChosen((now) => {
      const next = new Set(now);
      if (on) next.add(item.id);
      else next.delete(item.id);
      return next;
    });

  return (
    <>
      <PageHead title="Needs attention" />
      {message?.kind === 'ok' ? <Toast key={message.text + seq}>{message.text}</Toast> : null}
      {message?.kind === 'error' && items ? (
        <ErrorNote>
          <p>{message.text}</p>
        </ErrorNote>
      ) : null}
      <div className="cards">
        {deciding ? (
          <DecisionForm
            key={`${deciding.item.id}-${deciding.decision}`}
            item={deciding.item}
            decision={deciding.decision}
            busy={busy}
            onSubmit={(reason) => void decide(reason)}
            onCancel={() => setDeciding(null)}
          />
        ) : null}
        {marking ? (
          <DealtForm
            key={marking.join()}
            count={marking.length}
            busy={busy}
            onSubmit={(note) => void markDealt(note)}
            onCancel={() => setMarking(null)}
          />
        ) : null}
        <Card
          title="Uploads from station devices"
          sub={
            view === 'open'
              ? 'Records from station devices that were held for a manager or refused. Held records wait for you to approve or refuse them; mark the others as dealt with once you have.'
              : 'Entries marked as dealt with, newest first, with who marked them and their note.'
          }
        >
          <div className="form-row">
            <Switch
              label="Show"
              options={[
                { value: 'open', label: 'Open' },
                { value: 'dealt', label: 'Dealt with' },
              ]}
              value={view}
              onChange={(next) => {
                if (next === view) return;
                setMessage(null);
                setItems(null);
                setChosen(new Set());
                setMarking(null);
                setView(next);
              }}
            />
            {view === 'open' && markable.length > 0 ? (
              <>
                <button
                  type="button"
                  className="btn alt"
                  onClick={() =>
                    setChosen(
                      chosen.size === markable.length
                        ? new Set()
                        : new Set(markable.map((item) => item.id)),
                    )
                  }
                >
                  {chosen.size === markable.length ? 'Choose none' : 'Choose all'}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={chosen.size === 0}
                  onClick={() => setMarking([...chosen])}
                >
                  {chosen.size === 0
                    ? 'Mark chosen as dealt with'
                    : `Mark ${chosen.size} as dealt with`}
                </button>
              </>
            ) : null}
          </div>
          {items ? (
            <>
              {view === 'open' && open !== null && open > items.length ? (
                <p className="muted">{moreText(items.length, open)}</p>
              ) : null}
              <AttentionTable
                items={items}
                mayDecide={(item) => can(me, 'sync.attention.decide', item.stationId)}
                onDecide={(item, decision) => setDeciding({ item, decision })}
                chosen={chosen}
                onChoose={view === 'open' ? choose : undefined}
                onDealt={view === 'open' ? (item) => setMarking([item.id]) : undefined}
                empty={
                  view === 'open'
                    ? 'Nothing needs attention. Every upload went through.'
                    : 'Nothing has been marked as dealt with yet.'
                }
              />
            </>
          ) : message ? (
            <LoadError
              onRetry={() => {
                setMessage(null);
                setAttempt((n) => n + 1);
              }}
            >
              {message.text}
            </LoadError>
          ) : (
            <Loading lines={3} label="Loading the list" />
          )}
        </Card>
        <PinApprovals />
      </div>
    </>
  );
}

function textOf(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}
