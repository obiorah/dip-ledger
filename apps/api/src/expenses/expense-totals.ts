import {
  and,
  asc,
  expenseDecisions,
  expenses,
  gte,
  inArray,
  lte,
  type TenantTx,
} from '@dip-ledger/db';
import {
  expenseStatus,
  expenseTotals,
  type ExpenseGrouping,
  type ExpenseStatus,
} from '@dip-ledger/domain';
import type { ExpenseTotalRow } from '@dip-ledger/contracts';

// EXP1-05 (P1.6): expenses added up by category, station and day. The Expenses page uses it now; the daily
// sales report and the station P&L (P1.7) take the same figures from expenseFigures().

export interface CountedExpense {
  id: string;
  stationId: string;
  categoryId: string;
  tradingDay: string;
  amountKobo: bigint;
  status: ExpenseStatus;
}

export interface ExpenseFigures {
  byCategory: ExpenseTotalRow[];
  byStation: ExpenseTotalRow[];
  byDay: ExpenseTotalRow[];
}

const SHOWN: readonly ExpenseStatus[] = ['approved', 'pending', 'rejected'];

/**
 * EXP1-05: approved, pending and rejected amounts by one grouping. Withdrawn and reversed expenses are in no
 * figure. The sums are the domain's expenseTotals, one status at a time.
 */
export function totalsBy(rows: readonly CountedExpense[], by: ExpenseGrouping): ExpenseTotalRow[] {
  const keyOf = (row: {
    stationId: string | null;
    categoryId: string | null;
    tradingDay: string | null;
  }) => (by === 'station' ? row.stationId! : by === 'category' ? row.categoryId! : row.tradingDay!);
  const found = new Map<string, ExpenseTotalRow>();
  const order: string[] = [];
  for (const status of SHOWN) {
    for (const total of expenseTotals(
      rows.filter((row) => row.status === status),
      [by],
    )) {
      const key = keyOf(total);
      let row = found.get(key);
      if (!row) {
        row = {
          ...(by === 'station' ? { stationId: key } : {}),
          ...(by === 'category' ? { categoryId: key } : {}),
          ...(by === 'day' ? { tradingDay: key } : {}),
          approvedKobo: '0',
          pendingKobo: '0',
          rejectedKobo: '0',
          count: 0,
        };
        found.set(key, row);
        order.push(key);
      }
      row[`${status}Kobo` as 'approvedKobo'] = total.amountKobo.toString();
      row.count += total.count;
    }
  }
  const approved = (row: ExpenseTotalRow) => BigInt(row.approvedKobo);
  return order
    .map((key) => found.get(key)!)
    .sort((a, b) =>
      by === 'day'
        ? a.tradingDay!.localeCompare(b.tradingDay!)
        : approved(b) > approved(a)
          ? 1
          : approved(b) < approved(a)
            ? -1
            : 0,
    );
}

export function figuresOf(rows: readonly CountedExpense[]): ExpenseFigures {
  return {
    byCategory: totalsBy(rows, 'category'),
    byStation: totalsBy(rows, 'station'),
    byDay: totalsBy(rows, 'day'),
  };
}

/** The expenses of these stations on these trading days, each with its status now. */
export async function countedExpenses(
  tx: TenantTx,
  of: { stationIds: 'all' | readonly string[]; from: string; to: string },
): Promise<CountedExpense[]> {
  if (of.stationIds !== 'all' && of.stationIds.length === 0) return [];
  const found = await tx
    .select({
      id: expenses.id,
      stationId: expenses.stationId,
      categoryId: expenses.categoryId,
      tradingDay: expenses.tradingDay,
      amountKobo: expenses.amountKobo,
    })
    .from(expenses)
    .where(
      and(
        gte(expenses.tradingDay, of.from),
        lte(expenses.tradingDay, of.to),
        of.stationIds === 'all' ? undefined : inArray(expenses.stationId, [...of.stationIds]),
      ),
    );
  const statuses = await statusesOf(
    tx,
    found.map((row) => row.id),
  );
  return found.map((row) => ({ ...row, status: statuses(row.id) }));
}

/** Each expense's status from its decisions (expenseStatus). */
export async function statusesOf(
  tx: TenantTx,
  expenseIds: readonly string[],
): Promise<(expenseId: string) => ExpenseStatus> {
  const decisions = new Map<string, { decision: string }[]>();
  // Read in slices, so a long period never builds one huge IN list.
  for (let start = 0; start < expenseIds.length; start += 1000) {
    const rows = await tx
      .select({ expenseId: expenseDecisions.expenseId, decision: expenseDecisions.decision })
      .from(expenseDecisions)
      .where(inArray(expenseDecisions.expenseId, expenseIds.slice(start, start + 1000)))
      .orderBy(asc(expenseDecisions.step));
    for (const row of rows) {
      const list = decisions.get(row.expenseId) ?? [];
      list.push(row);
      decisions.set(row.expenseId, list);
    }
  }
  return (expenseId) => expenseStatus(decisions.get(expenseId) ?? []);
}

/**
 * EXP1-05: the figures P1.7 needs (the daily sales report and the station P&L), by category, station and
 * day, for any stations and period.
 */
export async function expenseFigures(
  tx: TenantTx,
  of: { stationIds: 'all' | readonly string[]; from: string; to: string },
): Promise<ExpenseFigures> {
  return figuresOf(await countedExpenses(tx, of));
}
