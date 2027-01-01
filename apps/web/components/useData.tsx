'use client';

import { useCallback, useEffect, useState } from 'react';
import type { RowProblem } from '@dip-ledger/domain';
import { ApiError } from '../lib/api';
import { PlanHint } from './plan-hint';
import { ErrorNote, Toast } from './ui';

/** Runs an action, says how it went, then reloads. Resolves to whether it worked. */
export type Act = (action: () => Promise<unknown>, done: string) => Promise<boolean>;

interface Message {
  kind: 'ok' | 'error';
  text: string;
  problems: RowProblem[];
  /** The API's reason, when it gave one. */
  code?: string;
  /** A new number for each message, so the same success twice shows twice. */
  seq: number;
}

let seq = 0;

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.';
}

/**
 * A page's data and what its buttons do with it. `fetcher` must keep its identity between renders
 * (useCallback): a new one loads again.
 */
export function useData<T>(fetcher: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const fail = useCallback((error: unknown) => {
    setMessage({
      kind: 'error',
      text: errorText(error),
      problems: error instanceof ApiError ? error.problems : [],
      code: error instanceof ApiError ? error.code : undefined,
      seq: ++seq,
    });
  }, []);

  // Section 9: whether the first load failed, so the card can say so and offer Try again.
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => {
    setLoadFailed(false);
    setMessage(null);
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    let live = true;
    fetcher().then(
      (next) => {
        if (!live) return;
        setData(next);
        setLoadFailed(false);
      },
      (error: unknown) => {
        if (!live) return;
        fail(error);
        setLoadFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [fetcher, fail, attempt]);

  // RPT-01 (CTO review of 25 Dec 2026): loads again in the background. The figures on screen stay until the
  // new ones arrive, and a failure leaves them and any message as they were.
  const refresh = useCallback(async () => {
    try {
      setData(await fetcher());
    } catch {
      // The next refresh, or the person's own reload, tries again.
    }
  }, [fetcher]);

  const act: Act = async (action, done) => {
    setMessage(null);
    try {
      await action();
      setData(await fetcher());
      setMessage({ kind: 'ok', text: done, problems: [], seq: ++seq });
      return true;
    } catch (error) {
      fail(error);
      return false;
    }
  };
  return { data, act, fail, message, loadFailed: loadFailed && data === null, reload, refresh };
}

/** RPT-01: how often a page that shows the day loads again while it is in front of the person. */
export const REFRESH_MS = 5 * 60 * 1000;

/**
 * RPT-01 (CTO review of 25 Dec 2026): runs `refresh` when the person comes back to the tab, and every five
 * minutes while the tab is visible. A hidden tab does not load.
 */
export function useRefresh(refresh: () => unknown, every: number = REFRESH_MS) {
  useEffect(() => watchVisible(document, refresh, every), [refresh, every]);
}

/** The part of `document` that useRefresh needs, so a test can stand in for it. */
export interface VisibleDocument {
  visibilityState: DocumentVisibilityState;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

/** Calls `refresh` on coming back to the tab and every `every` ms while visible; returns the stop. */
export function watchVisible(doc: VisibleDocument, refresh: () => unknown, every: number) {
  const onVisible = () => {
    if (doc.visibilityState === 'visible') void refresh();
  };
  const timer = setInterval(onVisible, every);
  doc.addEventListener('visibilitychange', onVisible);
  return () => {
    clearInterval(timer);
    doc.removeEventListener('visibilitychange', onVisible);
  };
}

/**
 * How an action went (section 8 of the redesign): a success is a message at the foot of the screen
 * that goes away; an error stays beside the form, with its table of problems.
 */
export function Outcome({ message }: { message: Message | null }) {
  if (!message) return null;
  if (message.kind === 'ok') return <Toast key={message.seq}>{message.text}</Toast>;
  return (
    <ErrorNote>
      <p>{message.text}</p>
      <ProblemTable problems={message.problems} />
      <PlanHint code={message.code} />
    </ErrorNote>
  );
}

/** SET-03, SET-08: what is wrong in a file or a chart, by row and column. */
export function ProblemTable({ problems }: { problems: readonly RowProblem[] }) {
  if (problems.length === 0) return null;
  return (
    <table className="t problems">
      <thead>
        <tr>
          <th>Row</th>
          <th>Column</th>
          <th>Problem</th>
        </tr>
      </thead>
      <tbody>
        {problems.map((problem, i) => (
          <tr key={i}>
            <td>{problem.row}</td>
            <td>{problem.column}</td>
            <td>{problem.message}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Saves a file the API made to the person's computer. */
export function saveFile(name: string, file: Blob) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}
