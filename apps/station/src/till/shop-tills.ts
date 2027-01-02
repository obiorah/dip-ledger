import { tradingDayOf, type TerminalTotal } from '@dip-ledger/domain';
import type { SyncToken } from '@dip-ledger/contracts';
import { takingsByTill, type TillDb } from './till-store';

// PRD-GAPS No. 112 (ADR 0038): the station's shop tills that were counted, with their card sales and the totals of the
// terminals they used, for the day's card check. The server's come with the sync token; one counted on this phone is
// here at once, and stands until the token has it.

export interface ShopTill {
  tillId: string;
  tradingDay: string;
  cashierName: string | null;
  cardKobo: bigint;
  /** The last entry of each terminal. Empty: not entered. */
  terminals: TerminalTotal[];
}

/** Keeps what the sync token said. An older server says nothing: then nothing changes. */
export async function rememberShopTills(
  tx: { execute(sql: string, params?: unknown[]): Promise<unknown> },
  tills: SyncToken['shopTills'],
): Promise<void> {
  if (!tills) return;
  await tx.execute('DELETE FROM shop_tills');
  for (const till of tills)
    await tx.execute(
      'INSERT INTO shop_tills (id, trading_day, card_kobo, terminals) VALUES (?, ?, ?, ?)',
      [till.tillId, till.tradingDay, till.cardKobo, JSON.stringify(till.terminals)],
    );
}

type Row = Record<string, string | null>;

const keyOf = (label: string) => label.trim().toLowerCase();

/** The terminals a closing on this phone carries, until the server's copy of it comes. */
export function closingTerminals(text: string | null, at: string | null): TerminalTotal[] {
  if (!text) return [];
  return (JSON.parse(text) as { label: string; total_kobo: string }[]).map((each) => ({
    label: each.label,
    totalKobo: BigInt(each.total_kobo),
    enteredAt: new Date(at ?? 0),
  }));
}

export async function readShopTills(
  db: Pick<TillDb, 'getAll'>,
  dayStart: string,
): Promise<ShopTill[]> {
  const told = await db.getAll<Row>(
    `SELECT s.id, s.trading_day, s.card_kobo, s.terminals, t.cashier_name
       FROM shop_tills s LEFT JOIN till_sessions t ON t.id = s.id`,
  );
  const counted = await db.getAll<Row>(
    `SELECT c.till_session_id AS id, c.terminals, c.closed_at, t.trading_day, t.opened_at, t.cashier_name
       FROM till_closings c JOIN till_sessions t ON t.id = c.till_session_id
      WHERE c.terminals IS NOT NULL ORDER BY c.attempt`,
  );
  const tills = new Map<string, ShopTill>(
    told.map((row) => [
      row.id!,
      {
        tillId: row.id!,
        tradingDay: row.trading_day!,
        cashierName: row.cashier_name ?? null,
        cardKobo: BigInt(row.card_kobo ?? 0),
        terminals: (
          JSON.parse(row.terminals ?? '[]') as {
            label: string;
            totalKobo: string;
            enteredAt: string;
          }[]
        ).map((each) => ({
          label: each.label,
          totalKobo: BigInt(each.totalKobo),
          enteredAt: new Date(each.enteredAt),
        })),
      },
    ]),
  );
  if (counted.length === 0) return [...tills.values()];
  const here = `SELECT till_session_id FROM till_closings WHERE terminals IS NOT NULL`;
  const paid = await db.getAll<Row>(
    `SELECT s.till_session_id, s.payments,
            (SELECT json_group_array(json_object('method', p.method, 'amount_kobo', p.amount_kobo))
               FROM mart_sale_payments p WHERE p.sale_id = s.id) AS rows
       FROM mart_sales s
      WHERE s.till_session_id IN (${here})
        AND NOT EXISTS (SELECT 1 FROM mart_sale_voids v WHERE v.sale_id = s.id)`,
  );
  const refunds = await db.getAll<Row>(
    `SELECT till_session_id, refund_method, refund_kobo FROM mart_returns WHERE till_session_id IN (${here})`,
  );
  const takings = takingsByTill(paid, refunds);
  for (const row of counted) {
    const mine = closingTerminals(row.terminals ?? null, row.closed_at ?? null);
    const given = new Set(mine.map(({ label }) => keyOf(label)));
    const before = tills.get(row.id!)?.terminals ?? [];
    tills.set(row.id!, {
      tillId: row.id!,
      tradingDay: row.trading_day ?? tradingDayOf(new Date(row.opened_at!), dayStart),
      cashierName: row.cashier_name ?? null,
      cardKobo: takings.get(row.id!)?.cardKobo ?? 0n,
      terminals: [...before.filter(({ label }) => !given.has(keyOf(label))), ...mine],
    });
  }
  return [...tills.values()];
}
