'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { NotificationInbox } from '@dip-ledger/contracts';
import { api } from './api-client';

const FIRST_RETRY_MS = 2_000;
const LAST_RETRY_MS = 60_000;

export interface Inbox {
  inbox: NotificationInbox | null;
  reload: () => Promise<void>;
  records: RecordChanges;
}

/** PERF-5: for an open dashboard: when something was recorded, and whether the page is told of it at all. */
export interface RecordChanges {
  /** Returns how to stop listening. */
  listen: (changed: () => void) => () => void;
  connected: () => boolean;
}

/**
 * NOT-01: the signed-in person's inbox, fetched again whenever the API says it changed. While the live
 * connection is down the page still works; connecting again fetches what was missed.
 * ADM-06: support has no inbox in the business, so nothing is `live` there.
 */
export function useInbox(tenantId: string | null, live = true): Inbox {
  const [held, setHeld] = useState<{ tenantId: string; inbox: NotificationInbox } | null>(null);

  const listeners = useRef(new Set<() => void>());
  const connected = useRef(false);
  const [records] = useState<RecordChanges>(() => ({
    listen: (changed) => {
      listeners.current.add(changed);
      return () => listeners.current.delete(changed);
    },
    connected: () => connected.current,
  }));

  const reload = useCallback(async () => {
    if (!tenantId) return;
    try {
      setHeld({ tenantId, inbox: await api.notifications() });
    } catch {
      // The count stays as it was; the page itself says when the API can't be reached.
    }
  }, [tenantId]);

  useEffect(() => {
    if (!tenantId || !live) return;
    let socket: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retry = FIRST_RETRY_MS;
    let open = true;
    let before = false;
    const changed = () => {
      for (const listener of listeners.current) listener();
    };
    const connect = () => {
      socket = new WebSocket(api.liveUrl);
      socket.onopen = () => {
        retry = FIRST_RETRY_MS;
        connected.current = true;
        // Whatever was recorded while the connection was away.
        if (before) changed();
        before = true;
      };
      // 'inbox' once on connecting, and then for every change of it; 'changed' when something was recorded.
      socket.onmessage = (message) => {
        if (message.data === 'changed') changed();
        else void reload();
      };
      socket.onclose = () => {
        connected.current = false;
        if (!open) return;
        timer = setTimeout(connect, retry);
        retry = Math.min(retry * 2, LAST_RETRY_MS);
      };
    };
    // Also without a live connection there is something to show. Deferred: an effect sets no state itself.
    timer = setTimeout(() => {
      void reload();
      connect();
    }, 0);
    return () => {
      open = false;
      connected.current = false;
      clearTimeout(timer);
      socket?.close();
    };
  }, [tenantId, live, reload]);

  return { inbox: held && held.tenantId === tenantId ? held.inbox : null, reload, records };
}
