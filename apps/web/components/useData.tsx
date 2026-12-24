'use client';

import { useCallback, useEffect, useState } from 'react';
import type { RowProblem } from '@dip-ledger/domain';
import { ApiError } from '../lib/api';
import { ErrorNote, Toast } from './ui';

/** Runs an action, says how it went, then reloads. Resolves to whether it worked. */
export type Act = (action: () => Promise<unknown>, done: string) => Promise<boolean>;

interface Message {
  kind: 'ok' | 'error';
  text: string;
  problems: RowProblem[];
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
  return { data, act, fail, message, loadFailed: loadFailed && data === null, reload };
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
