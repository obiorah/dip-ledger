'use client';

// NFR-25, NFR-18: the shared parts of the web redesign (docs/design/web-redesign, sections 5, 8 and 9).
// Every page builds from these, so a card, a table or a message looks and behaves the same everywhere.
import Link from 'next/link';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { formatNaira } from '@dip-ledger/domain';
import { Icon } from './Icon';
import { Sheet } from './Sheet';

/**
 * A white card: a head with its title and actions, then its content. With `focus`, it takes the focus when it
 * opens (README section 8: Change and Manage open their card under the table and move focus to it).
 */
export function Card({
  title,
  sub,
  actions,
  id,
  className,
  focus,
  children,
}: {
  title?: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
  id?: string;
  className?: string;
  focus?: boolean;
  children?: ReactNode;
}) {
  const titleId = useId();
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focus) ref.current?.focus();
  }, [focus]);
  return (
    <section
      ref={ref}
      className={className ? `card ${className}` : 'card'}
      id={id}
      tabIndex={focus ? -1 : undefined}
      aria-labelledby={title ? titleId : undefined}
    >
      {title || actions ? (
        <div className="head card-head">
          <div>
            {title ? <h2 id={titleId}>{title}</h2> : null}
            {sub ? <p className="muted">{sub}</p> : null}
          </div>
          {actions ? <div className="actions">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export interface Column<T> {
  /** The heading, and the label of the line in a stacked row. */
  label: string;
  cell: (row: T) => ReactNode;
  /** Money, litres and meters: figures font, right-aligned. */
  figure?: boolean;
  /** The stacked row's title line instead of a labelled line (one column at most). */
  title?: boolean;
  /** Buttons such as Change: the heading is for screen readers only, and a stacked row shows them unlabelled. */
  action?: boolean;
}

/**
 * NFR-18: the shared table. From 1131 px a table; at 1130 px and below each row is a block with its
 * title line and then every other column as a labelled line, none left out. Print always uses the table.
 */
export function DataTable<T>({
  columns,
  rows,
  rowKey,
  empty,
  caption,
  footer,
  phoneRow,
  selected,
}: {
  columns: readonly Column<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  /** One sentence saying what will appear here (section 9). */
  empty: ReactNode;
  caption?: string;
  /** A totals row, already laid out by column. */
  footer?: readonly ReactNode[];
  /**
   * A row of its own on phones, in place of the labelled lines, where the screen draws one (Shifts: name and
   * value; pump and time; status and difference). It must still show every column.
   */
  phoneRow?: (row: T) => ReactNode;
  /** The row whose card is open under the table (Change, Manage). */
  selected?: (row: T) => boolean;
}) {
  if (rows.length === 0) return <Empty>{empty}</Empty>;
  const lead = columns.find((column) => column.title);
  return (
    <>
      <div className="desk">
        <table className="t">
          {caption ? <caption className="sr-only">{caption}</caption> : null}
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column.label} scope="col" className={column.figure ? 'r' : undefined}>
                  {column.action ? <span className="sr-only">{column.label}</span> : column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={rowKey(row)} className={selected?.(row) ? 'selected' : undefined}>
                {columns.map((column) => (
                  <td key={column.label} className={column.figure ? 'r num' : undefined}>
                    {column.cell(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {footer ? (
            <tfoot>
              <tr>
                {footer.map((cell, i) => (
                  <td key={i} className={columns[i]?.figure ? 'r num' : undefined}>
                    {cell}
                  </td>
                ))}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
      <ul className="mob stack-rows" aria-label={caption}>
        {rows.map((row) =>
          phoneRow ? (
            <li key={rowKey(row)} className="phone-row">
              {phoneRow(row)}
            </li>
          ) : (
            <li key={rowKey(row)} className={selected?.(row) ? 'stack-row selected' : 'stack-row'}>
              {lead ? <div className="stack-row-title">{lead.cell(row)}</div> : null}
              <dl>
                {columns
                  .filter((column) => column !== lead && !column.action)
                  .map((column) => {
                    const value = column.cell(row);
                    return (
                      <div key={column.label} className="stack-row-line">
                        <dt className="muted">{column.label}</dt>
                        {/* A label with nothing beside it reads as missing: say there is none. */}
                        <dd className={column.figure ? 'num' : undefined}>
                          {isBlank(value) ? <span className="muted">None</span> : value}
                        </dd>
                      </div>
                    );
                  })}
              </dl>
              {columns
                .filter((column) => column.action)
                .map((column) => (
                  <div key={column.label} className="stack-row-actions">
                    {column.cell(row)}
                  </div>
                ))}
            </li>
          ),
        )}
        {footer ? (
          <li className="stack-row stack-row-sum">
            {lead && !isBlank(footer[columns.indexOf(lead)]) ? (
              <div className="stack-row-title">{footer[columns.indexOf(lead)]}</div>
            ) : null}
            <dl>
              {footer.map((cell, i) =>
                isBlank(cell) || columns[i] === lead ? null : (
                  <div key={i} className="stack-row-line">
                    <dt className="muted">{columns[i]?.label}</dt>
                    <dd className={columns[i]?.figure ? 'num' : undefined}>{cell}</dd>
                  </div>
                ),
              )}
            </dl>
          </li>
        ) : null}
      </ul>
    </>
  );
}

function isBlank(cell: ReactNode): boolean {
  return cell === null || cell === undefined || cell === '';
}

export type ChipTone = 'wait' | 'closed' | 'open' | 'back' | 'stale' | 'plain';

/** A state in a word or two: "Waiting for you", "Closed", "Open", "Sent back". */
export function Chip({ tone, children }: { tone: ChipTone; children: ReactNode }) {
  return <span className={`chip ${tone}`}>{children}</span>;
}

/**
 * A switch between a few views (Value or Litres, 7 or 14 days, the tabs of Products and Prices).
 * Buttons with aria-pressed, in a labelled group; it wraps on phones.
 */
export function Switch<V extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { value: V; label: ReactNode }[];
  value: V;
  onChange: (value: V) => void;
}) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/**
 * A panel over the right edge, 520 px, full width on phones: shift details, notifications. A modal
 * dialog with a close button; Escape and the shade close it too, and focus goes back to the opener.
 */
export function Panel({
  open,
  onClose,
  title,
  sub,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  sub?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Sheet open={open} onClose={onClose} side="right" label={title}>
      <div className="side-panel">
        <div className="side-panel-head">
          <div>
            <h2>{title}</h2>
            {sub ? <p className="muted">{sub}</p> : null}
          </div>
          <button type="button" className="x" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={22} />
          </button>
        </div>
        {children}
      </div>
    </Sheet>
  );
}

/** How long a success message stays before it goes away by itself. */
export const TOAST_MS = 5000;

/** A success, at the foot of the screen; it goes away by itself (section 8, results of an action). */
export function Toast({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setShown(false), TOAST_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div role="status" className="toast no-print" hidden={!shown}>
      {children}
    </div>
  );
}

/** An error: it stays beside the form until the next action. */
export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="note-error">
      {children}
    </div>
  );
}

/** Section 9, loading: quiet blocks at the card's final height, so nothing jumps when the data comes. */
export function Loading({ lines = 3, label = 'Loading' }: { lines?: number; label?: string }) {
  return (
    <div className="loading" role="status" aria-label={label}>
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} className="block" aria-hidden="true" />
      ))}
    </div>
  );
}

/** Section 9, empty: one sentence saying what will appear here. */
export function Empty({ children }: { children: ReactNode }) {
  return <p className="muted empty">{children}</p>;
}

/** Section 9, error: one sentence and Try again, inside the card that failed. Other cards still work. */
export function LoadError({ children, onRetry }: { children: ReactNode; onRetry: () => void }) {
  return (
    <div className="load-error" role="alert">
      <p>{children}</p>
      <button type="button" className="btn alt" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

/**
 * ▼ ▲ ✓ ● drawn, not typed: no font has to have them, so they look the same in every font and on every system,
 * sized to the text and sitting on its line (globals.css .mark).
 */
const MARK_SHAPES: Record<string, ReactNode> = {
  '▼': <path d="M0 1.5h12L6 11.5z" />,
  '▲': <path d="M0 10.5h12L6 0.5z" />,
  '✓': (
    <path
      d="M1.5 6.5l3 3.25L10.5 2.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  '●': <circle cx="6" cy="6" r="4" />,
};

/** A mark that goes with words (▼ ▲ ✓ ●); the words say it, so a screen reader skips the mark. */
export function Mark({ children }: { children: string }) {
  const shape = MARK_SHAPES[children];
  if (!shape) return <span aria-hidden="true">{children} </span>;
  return (
    <svg
      className="mark"
      viewBox="0 0 12 12"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      {shape}
    </svg>
  );
}

export type DifferenceTone = 'short' | 'over' | 'balanced' | 'none';

/** BR-SHF-07: below zero is a shortage. null is a shift not counted yet, which is never ₦0.00. */
export function differenceOf(varianceKobo: string | null): {
  tone: DifferenceTone;
  mark: string | null;
  words: string;
} {
  if (varianceKobo === null) return { tone: 'none', mark: null, words: 'Not counted yet' };
  const variance = BigInt(varianceKobo);
  if (variance === 0n) return { tone: 'balanced', mark: '✓', words: 'No difference' };
  return variance < 0n
    ? { tone: 'short', mark: '▼', words: `Short ₦${formatNaira(-variance)}` }
    : { tone: 'over', mark: '▲', words: `Over ₦${formatNaira(variance)}` };
}

/**
 * NFR-16, NFR-25: a cash difference with its mark, words and colour, the same on every page:
 * "▼ Short ₦5,000.00", "▲ Over ₦250.00", "✓ No difference", "Not counted yet".
 */
export function Difference({
  varianceKobo,
  className,
}: {
  varianceKobo: string | null;
  className?: string;
}) {
  const { tone, mark, words } = differenceOf(varianceKobo);
  return (
    <span className={`diff ${tone}${className ? ` ${className}` : ''}`}>
      {mark ? <Mark>{mark}</Mark> : null}
      {words}
    </span>
  );
}

/**
 * W150: a page opened by its address without its permission. It never names the permission; the server
 * refuses the data either way.
 */
export function NoAccess() {
  return (
    <Card>
      <p>You do not have access to this page.</p>
      <p>
        <Link href="/">Go to Home</Link>
      </p>
    </Card>
  );
}
