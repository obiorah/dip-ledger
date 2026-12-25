'use client';

import { PageHead } from '../../../components/PageHead';
import { useEffect, useState } from 'react';
import type { AttentionItem } from '../../../lib/api';
import { can } from '../../../lib/session';
import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import { AttentionTable, DecisionForm } from '../../../components/attention';
import { Card, ErrorNote, LoadError, Loading, Toast } from '../../../components/ui';

/**
 * DEV-09 (CTO decision, 18 Dec 2026): uploads from station devices that the server held for a
 * manager or refused, at the stations the user manages. A held one is approved or refused here.
 * Nothing a device sends is dropped silently.
 * TODO(DEV-09): push notifications to station managers come later; this page is the notice for now.
 */
export default function AttentionPage() {
  const { me } = useOffice();
  const [items, setItems] = useState<AttentionItem[] | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [deciding, setDeciding] = useState<{
    item: AttentionItem;
    decision: 'approve' | 'refuse';
  } | null>(null);
  const [busy, setBusy] = useState(false);
  // Section 9: Try again loads the list again; each success shows its message anew.
  const [attempt, setAttempt] = useState(0);
  const [seq, setSeq] = useState(0);

  useEffect(() => {
    let live = true;
    api
      .syncAttention()
      .then((result) => {
        if (live) setItems(result);
      })
      .catch((error: unknown) => {
        if (live) setMessage({ kind: 'error', text: textOf(error, 'Could not load the list.') });
      });
    return () => {
      live = false;
    };
  }, [attempt]);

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
    try {
      setItems(await api.syncAttention());
    } catch {
      // The message above already says what happened; the old list stays.
    }
  };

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
        <Card
          title="Uploads from station devices"
          sub="Records from station devices that were held for a manager or refused. Held records wait for you to approve or refuse them."
        >
          {items ? (
            <AttentionTable
              items={items}
              mayDecide={(item) => can(me, 'sync.attention.decide', item.stationId)}
              onDecide={(item, decision) => setDeciding({ item, decision })}
            />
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
      </div>
    </>
  );
}

function textOf(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}
