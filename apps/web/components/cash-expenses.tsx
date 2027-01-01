// EXP1-03, EXP1-04 (P1.6): what a shift's or till's cash expenses did to its expected cash. Approved ones are
// a line of the figures; pending and rejected ones are listed below them and change nothing. An expense
// approved after the count leaves the count as it was and adds the figures "after expenses".
import type { AfterExpensesItem, SessionExpenses } from '@dip-ledger/contracts';
import { formatNaira } from '@dip-ledger/domain';
import { formatLagos } from '../lib/time';

const naira = (kobo: string) => `₦${formatNaira(BigInt(kobo))}`;

/** "−₦5,000.00", "+₦250.00", "₦0.00". */
function signed(kobo: string): string {
  const value = BigInt(kobo);
  if (value === 0n) return '₦0.00';
  return value < 0n ? `−₦${formatNaira(-value)}` : `+₦${formatNaira(value)}`;
}

/**
 * EXP1-03: the difference that stands now. It is the count's own difference, or the difference after
 * expenses once an expense was approved or reversed after the count. The count itself is never changed.
 */
export function differenceNow(count: {
  varianceKobo: string;
  afterExpenses?: AfterExpensesItem | null;
}): string {
  return count.afterExpenses?.varianceKobo ?? count.varianceKobo;
}

/**
 * EXP1-03: a count's difference in words, saying which is at the close and which is after expenses when an
 * expense was decided after the count: "Short ₦25,000.00 at the close, no difference after expenses".
 */
export function bothDifferences(
  count: { varianceKobo: string; afterExpenses?: AfterExpensesItem | null },
  words: (varianceKobo: string) => string,
): string {
  const atClose = words(count.varianceKobo);
  if (!count.afterExpenses) return atClose;
  const after = words(count.afterExpenses.varianceKobo);
  return `${atClose} at the close, ${after.charAt(0).toLowerCase()}${after.slice(1)} after expenses`;
}

/** EXP1-03: under a heading that shows the difference after expenses, the difference at the close. */
export function AtCloseNote({
  count,
  words,
}: {
  count: { varianceKobo: string; afterExpenses?: AfterExpensesItem | null } | null | undefined;
  words: (varianceKobo: string) => string;
}) {
  if (!count?.afterExpenses) return null;
  return <p className="muted sm">After expenses. At the close: {words(count.varianceKobo)}.</p>;
}

/** The label of the approved expenses line. */
export const LESS_EXPENSES = 'Less approved expenses';

/** EXP1-03: the figures after expenses decided since the count, or nothing. */
export function AfterExpensesLines({
  after,
  varianceKobo,
}: {
  after: AfterExpensesItem | null | undefined;
  varianceKobo: string;
}) {
  if (!after) return null;
  return (
    <>
      <div className="line">
        <span>Difference at the close</span>
        <span className="num">{signed(varianceKobo)}</span>
      </div>
      <div className="line">
        <span>Cash expected after expenses</span>
        <span className="num">{naira(after.expectedCashKobo)}</span>
      </div>
      <div className="line sum">
        <span>Difference after expenses</span>
        <span className="num">{signed(after.varianceKobo)}</span>
      </div>
      <p className="muted sm">
        An expense was decided after the count, on {formatLagos(after.at)}. The count stays as it
        was.
      </p>
    </>
  );
}

const STATUS_TEXT: Record<string, string> = {
  approved: 'approved',
  pending: 'waiting for approval',
  rejected: 'rejected, unapproved cash out',
  withdrawn: 'withdrawn',
  reversed: 'reversed',
};

/** EXP1-03, EXP1-04: the cash expenses, with the pending and rejected ones set apart. */
export function CashExpenseList({ expenses }: { expenses: SessionExpenses | undefined }) {
  if (!expenses || expenses.items.length === 0) return null;
  return (
    <div>
      <h3>Expenses paid from this cash</h3>
      <ul className="counts">
        {expenses.items.map((item) => (
          <li key={item.id}>
            {item.categoryName}, {naira(item.amountKobo)} to {item.payee}, by{' '}
            {item.madeByName ?? 'Unknown'} at {formatLagos(item.madeAt)}:{' '}
            {item.ownerSelfReversed
              ? 'Owner self-reversed'
              : (STATUS_TEXT[item.status] ?? item.status)}
            .
            {item.arrivedAfterCountAt ? (
              <>
                {' '}
                <span className="chip wait">Arrived after the count</span> on{' '}
                {formatLagos(item.arrivedAfterCountAt)}.
              </>
            ) : null}
          </li>
        ))}
      </ul>
      {expenses.automaticTogether ? (
        <p className="muted sm">
          {expenses.automaticTogether.count} expenses approved automatically,{' '}
          {naira(expenses.automaticTogether.totalKobo)} together. Each was within the station’s
          limit.
        </p>
      ) : null}
      {BigInt(expenses.pendingKobo) > 0n ? (
        <p className="muted sm">
          {naira(expenses.pendingKobo)} waits for approval and is not taken off the expected cash.
        </p>
      ) : null}
      {BigInt(expenses.rejectedKobo) > 0n ? (
        <p className="muted sm">
          Unapproved cash out: {naira(expenses.rejectedKobo)} was paid out and rejected. It is not
          taken off the expected cash.
        </p>
      ) : null}
    </div>
  );
}
