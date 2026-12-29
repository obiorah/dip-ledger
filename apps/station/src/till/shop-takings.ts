import { formatNaira, shiftMartCashKobo } from '@dip-ledger/domain';
import { t } from '../i18n';
import { takingsByTill, type TillDb } from './till-store';

// POS-12, BR-SHF-09: what each shift's forecourt shop sales took, by method, voided sales left out. The
// shift screens show its cash, card and transfer on their own lines, and its card sales go through the same
// terminals as the fuel's, so the terminal comparison adds them.

export interface ShopTakings {
  cashKobo: bigint;
  cardKobo: bigint;
  transferKobo: bigint;
}

export const NO_SHOP_TAKINGS: ShopTakings = { cashKobo: 0n, cardKobo: 0n, transferKobo: 0n };

/** By shift id, from every forecourt till of the station this device holds, open or closed. */
export async function readShopTakings(
  db: Pick<TillDb, 'getAll'>,
): Promise<Map<string, ShopTakings>> {
  const tills = await db.getAll<Record<string, string | null>>(
    'SELECT id, shift_id FROM till_sessions WHERE shift_id IS NOT NULL',
  );
  if (tills.length === 0) return new Map();
  const paid = await db.getAll<Record<string, string | null>>(
    `SELECT s.till_session_id, s.payments,
            (SELECT json_group_array(json_object('method', p.method, 'amount_kobo', p.amount_kobo))
               FROM mart_sale_payments p WHERE p.sale_id = s.id) AS rows
       FROM mart_sales s
       JOIN till_sessions t ON t.id = s.till_session_id
      WHERE t.shift_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM mart_sale_voids v WHERE v.sale_id = s.id)`,
  );
  // A forecourt till takes no returns, so there are no refunds to net off.
  const byTill = takingsByTill(paid, []);
  const byShift = new Map<string, ShopTakings>();
  for (const till of tills) {
    const taken = byTill.get(String(till.id));
    if (!taken) continue;
    const shiftId = String(till.shift_id);
    const each = byShift.get(shiftId) ?? { ...NO_SHOP_TAKINGS };
    each.cashKobo += taken.cashKobo;
    each.cardKobo += taken.cardKobo;
    each.transferKobo += taken.transferKobo;
    byShift.set(shiftId, each);
  }
  return byShift;
}

/** POS-12: the reports with their shift's shop takings, for the shifts that sold in the shop. */
export function withShop<T extends { shiftId: string; shop?: ShopTakings }>(
  reports: T[],
  shop: ReadonlyMap<string, ShopTakings>,
): T[] {
  return reports.map((report) =>
    shop.has(report.shiftId) ? { ...report, shop: shop.get(report.shiftId)! } : report,
  );
}

/** POS-12: a snapshot whose reports carry their shifts' shop takings. */
export function withShopReports<S extends { reports: { shiftId: string; shop?: ShopTakings }[] }>(
  shop: ReadonlyMap<string, ShopTakings>,
  snapshot: S,
): S {
  return { ...snapshot, reports: withShop(snapshot.reports, shop) };
}

/**
 * POS-12: a report's shop lines as [label, amount]: its cash before the expected cash, so the figures add
 * up, and its card and transfer sales, not cash, after the difference.
 */
export function shopLines(
  count: {
    expectedSalesKobo: bigint;
    cardKobo: bigint;
    transferKobo: bigint;
    expectedCashKobo: bigint;
    pettyCashKobo?: bigint;
  },
  shop: ShopTakings | undefined,
): { before: [string, string][]; after: [string, string][] } {
  const money = (kobo: bigint) => `₦${formatNaira(kobo)}`;
  const cash = shiftMartCashKobo(count);
  return {
    before: [
      ...(cash !== 0n ? [[t('cash.mart'), money(cash)]] : []),
      // EXP1-03: approved expenses paid from the shift's cash.
      ...(count.pettyCashKobo ? [[t('cash.expenses'), `−${money(count.pettyCashKobo)}`]] : []),
    ] as [string, string][],
    after: [
      ...(shop && shop.cardKobo !== 0n ? [[t('cash.martCard'), money(shop.cardKobo)]] : []),
      ...(shop && shop.transferKobo !== 0n
        ? [[t('cash.martTransfer'), money(shop.transferKobo)]]
        : []),
    ] as [string, string][],
  };
}
