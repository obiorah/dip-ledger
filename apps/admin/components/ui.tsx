'use client';

import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';

export function Card({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="card" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

export const Chip = ({ name, look }: { name: string; look: string }) => (
  <span className={`chip ${look}`}>{name}</span>
);

/** Label and value pairs. */
export function Facts({ items }: { items: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="facts">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export interface Column<T> {
  label: string;
  cell: (row: T) => ReactNode;
  figure?: boolean;
}
/** A table on a wide screen; on a narrow one each row is a block of labelled lines. */
export function Table<T>({
  columns,
  rows,
  rowKey,
  caption,
  empty,
}: {
  columns: readonly Column<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  caption: string;
  empty: string;
}) {
  if (rows.length === 0) return <p className="muted">{empty}</p>;
  return (
    <table>
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr>
          {columns.map(({ label, figure }) => (
            <th key={label} scope="col" className={figure ? 'r' : undefined}>
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={rowKey(row)}>
            {columns.map(({ label, figure, cell }) => (
              <td key={label} data-label={label} className={figure ? 'r num' : undefined}>
                <div>{cell(row)}</div>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="labelled">
      <span>{label}</span>
      {children}
      {hint ? <small className="muted">{hint}</small> : null}
    </label>
  );
}

const textOf = (error: unknown) =>
  error instanceof Error ? error.message : 'Something went wrong. Try again.';

/** A page's data, loaded again by `reload`. `load` keeps its identity between renders. */
export function useLoad<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);
  const reload = useCallback(() => setTurn((n) => n + 1), []);
  useEffect(() => {
    let live = true;
    load().then(
      (next) => {
        if (!live) return;
        setData(next);
        setError(null);
      },
      (failure: unknown) => live && setError(textOf(failure)),
    );
    return () => {
      live = false;
    };
  }, [load, turn]);
  return { data, error, reload };
}

export const Problem = ({ children }: { children: ReactNode }) => (
  <p className="problem" role="alert">
    {children}
  </p>
);

/**
 * A form with its button and what came of it. `send` gets the fields by name; what it throws is shown beside the
 * button, and the fields stay as they were.
 */
export function ActionForm({
  children,
  button,
  done,
  danger,
  look,
  keep,
  send,
  onDone,
}: {
  children?: ReactNode;
  button: string;
  done?: string;
  danger?: boolean;
  look?: 'alt';
  /** The fields stay as typed after it worked. */
  keep?: boolean;
  send: (fields: Record<string, string>) => Promise<unknown>;
  onDone?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = Object.fromEntries(
      [...new FormData(form)].map(([key, value]) => [key, String(value).trim()]),
    );
    setBusy(true);
    setOutcome(null);
    try {
      await send(fields);
      if (done) setOutcome({ ok: true, text: done });
      if (!keep) form.reset();
      onDone?.();
    } catch (error) {
      setOutcome({ ok: false, text: textOf(error) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="action" onSubmit={(event) => void submit(event)}>
      {children}
      <div className="row">
        <button className={danger ? 'btn danger' : look ? `btn ${look}` : 'btn'} disabled={busy}>
          {button}
        </button>
        {outcome?.ok ? (
          <span className="done" role="status">
            {outcome.text}
          </span>
        ) : null}
      </div>
      {outcome && !outcome.ok ? <Problem>{outcome.text}</Problem> : null}
    </form>
  );
}

export const Reason = ({ hint }: { hint?: string }) => (
  <Field label="Reason" hint={hint ?? 'The owner sees it in their audit log.'}>
    <input className="field" name="reason" required minLength={3} maxLength={500} />
  </Field>
);
