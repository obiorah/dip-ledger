'use client';

import { useEffect, useState } from 'react';
import type { AttentionItem } from '../../../lib/api';
import { api } from '../../../components/api-client';
import { AttentionTable } from '../../../components/attention';

/**
 * DEV-09 (CTO decision, 18 Dec 2026): uploads from station devices that the server held for a
 * manager or refused, at the stations the user manages. Nothing a device sends is dropped silently.
 * TODO(DEV-09): push notifications to station managers come later; this page is the notice for now.
 */
export default function AttentionPage() {
  const [items, setItems] = useState<AttentionItem[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .syncAttention()
      .then((result) => {
        if (live) setItems(result);
      })
      .catch((error: unknown) => {
        if (live) setMessage(error instanceof Error ? error.message : 'Could not load the list.');
      });
    return () => {
      live = false;
    };
  }, []);

  return (
    <>
      <h1>Needs attention</h1>
      <p>
        Records from station devices that were held for a manager or refused. The device keeps each
        one too, with the same reason.
      </p>
      {message ? (
        <p className="error" role="status">
          {message}
        </p>
      ) : null}
      {items ? <AttentionTable items={items} /> : message ? null : <p>Loading…</p>}
    </>
  );
}
