// ADR 0023: times the shop-stock pages over HTTP with 3,000 items and about 100,000 stock-ledger rows at
// one station, 300 of the items moving between two stations. `pnpm --filter api test:speed` prints the
// table. It only measures: the targets stand beside the figures, as another machine gives other figures.
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import type { StockCountDetail } from '@dip-ledger/contracts';
import { addDays, tradingDayOf } from '@dip-ledger/domain';
import { signIn } from '../test/support/world.js';
import { cash, line, openTill, put, read, rows, sale, tillWorld } from '../test/mart/till-world.js';

const t = tillWorld();
const ITEMS = 3000;
const MOVED = 300;
const SALES = 30;
const RUNS = 5;

interface Timed {
  what: string;
  target: number | null;
  runs: number[];
}
const table: Timed[] = [];

async function timed<T>(what: string, target: number | null, runs: number, work: () => Promise<T>) {
  const took: number[] = [];
  let last!: T;
  for (let run = 0; run < runs; run += 1) {
    const from = performance.now();
    last = await work();
    took.push(performance.now() - from);
  }
  table.push({ what, target, runs: took });
  return last;
}

const good = async <T>(response: Response): Promise<T> => {
  if (response.status >= 300) throw new Error(`${response.status} ${await response.text()}`);
  return read<T>(response);
};

/** The items and a history of 70 days: receipts, sales, transfers that arrived. */
async function history() {
  const { tenantId, stationId, otherStationId, owner } = t.world;
  const values = [tenantId, stationId, owner.userId];
  await rows(
    `INSERT INTO products (tenant_id, kind, name, unit, vat_status)
     SELECT $1, 'mart', 'Speed item ' || lpad(n::text, 4, '0'), 'piece', 'standard'
       FROM generate_series(1, ${ITEMS - 2}) n`,
    [tenantId],
  );
  await rows(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
     SELECT $1, id, 50000, now() - interval '80 days', $2 FROM products
      WHERE tenant_id = $1 AND name LIKE 'Speed item%'`,
    [tenantId, owner.userId],
  );
  // Three receipts an item: 70, 40 and 10 days ago, each at a little more.
  await rows(
    `WITH s AS (INSERT INTO suppliers (tenant_id, name, created_by) VALUES ($1, 'Speed supplier', $3) RETURNING id),
     r AS (INSERT INTO goods_receipts (id, tenant_id, station_id, supplier_id, status, received_at, trading_day, received_by)
       SELECT gen_random_uuid(), $1, $2, s.id, 'posted', now() - d * interval '1 day', (now() - d * interval '1 day')::date, $3
         FROM s, unnest(ARRAY[70, 40, 10]) d RETURNING id, received_at, trading_day),
     l AS (INSERT INTO goods_receipt_lines (tenant_id, station_id, receipt_id, line_no, product_id, unit_name,
         factor_milli, quantity_milli, base_quantity_milli, unit_cost_kobo, cost_millikobo)
       SELECT $1, $2, r.id, row_number() OVER (PARTITION BY r.id ORDER BY p.id), p.id, 'piece', 1000, 200000, 200000,
              c.cost, c.cost * 1000
         FROM r CROSS JOIN (SELECT id FROM products WHERE tenant_id = $1 AND kind = 'mart') p
         CROSS JOIN LATERAL (SELECT 20000 + (hashtext(p.id::text || r.id::text) & 4095) AS cost) c
       RETURNING id, receipt_id, product_id, base_quantity_milli)
     INSERT INTO stock_ledger (tenant_id, station_id, product_id, quantity_milli, entry_type, source_id, occurred_at, trading_day)
     SELECT $1, $2, l.product_id, l.base_quantity_milli, 'receipt', l.id, r.received_at, r.trading_day
       FROM l JOIN r ON r.id = l.receipt_id`,
    values,
  );
  // Sales spread over the 69 days since.
  await rows(
    `INSERT INTO stock_ledger (tenant_id, station_id, product_id, quantity_milli, entry_type, source_id, occurred_at, trading_day)
     SELECT $1, $2, p.id, -(1 + (random() * 5)::int) * 1000, 'sale', gen_random_uuid(), w.at, w.at::date
       FROM (SELECT id FROM products WHERE tenant_id = $1 AND kind = 'mart') p
       CROSS JOIN generate_series(1, ${SALES}) n
       CROSS JOIN LATERAL (SELECT date_trunc('milliseconds', now() - interval '1 hour' - ((n * 2.2 + random()) * interval '1 day')) AS at
                             WHERE p.id IS NOT NULL) w`,
    [tenantId, stationId],
  );
  // 300 items went to the other station and came in 30 days ago, and 150 of them came back 20 days ago.
  for (const [from, to, days, many] of [
    [stationId, otherStationId, 30, MOVED],
    [otherStationId, stationId, 20, MOVED / 2],
  ] as const) {
    const [transfer] = await rows<{ id: string }>(
      `INSERT INTO stock_transfers (id, tenant_id, station_id, to_station_id, status, sent_at, sent_by, trading_day)
       VALUES (gen_random_uuid(), $1, $2, $3, 'received', now() - ${days} * interval '1 day', $4,
               (now() - ${days} * interval '1 day')::date) RETURNING id`,
      [tenantId, from, to, owner.userId],
    );
    await rows(
      `WITH a AS (INSERT INTO stock_transfer_arrivals (id, tenant_id, station_id, transfer_id, arrived_at, received_by, trading_day)
           SELECT gen_random_uuid(), $1, $3, id, sent_at + interval '2 hours', $4, trading_day FROM stock_transfers WHERE id = $5
           RETURNING id, arrived_at, trading_day),
       l AS (INSERT INTO stock_transfer_lines (tenant_id, station_id, transfer_id, line_no, product_id, quantity_milli)
           SELECT $1, $2, $5, row_number() OVER (ORDER BY name), id, 20000 FROM products
            WHERE tenant_id = $1 AND name LIKE 'Speed item%' ORDER BY name LIMIT ${many} RETURNING id, product_id),
       b AS (INSERT INTO stock_transfer_arrival_lines (id, tenant_id, station_id, arrival_id, transfer_line_id, product_id, received_milli)
           SELECT gen_random_uuid(), $1, $3, a.id, l.id, l.product_id, 20000 FROM l, a RETURNING id, product_id)
       INSERT INTO stock_ledger (tenant_id, station_id, product_id, quantity_milli, entry_type, source_id, occurred_at, trading_day)
       SELECT $1, $2, l.product_id, -20000, 'transfer_out', l.id, a.arrived_at - interval '2 hours', a.trading_day FROM l, a
       UNION ALL SELECT $1, $3, b.product_id, 20000, 'transfer_in', b.id, a.arrived_at, a.trading_day FROM b, a`,
      [tenantId, from, to, owner.userId, transfer!.id],
    );
  }
  await rows('ANALYZE', []);
}

it('ADR 0023 times the stock pages with 3,000 items and 100,000 rows', async () => {
  await history();
  const station = t.world.stationId;
  const [size] = await rows<{ rows: number; items: number }>(
    `SELECT count(*)::int AS rows, count(DISTINCT product_id)::int AS items FROM stock_ledger WHERE tenant_id = $1`,
  );
  const first = async () => good(await t.owner.get(`/mart/stock?stationId=${station}`));
  await timed('First read after the history was loaded', null, 1, first);
  const levels = await timed('Stock page', 500, RUNS, async () =>
    good<{ productId: string }[]>(await t.owner.get(`/mart/stock?stationId=${station}`)),
  );
  expect(levels).toHaveLength(ITEMS);
  await timed('Valuation, now', 500, RUNS, async () =>
    good(await t.owner.get(`/mart/valuation?stationId=${station}`)),
  );
  const past = addDays(tradingDayOf(new Date(), '06:00'), -35);
  await timed('Valuation, 35 days ago', 500, RUNS, async () =>
    good(await t.owner.get(`/mart/valuation?stationId=${station}&day=${past}`)),
  );
  const [busy] = await rows<{ id: string }>(
    `SELECT product_id AS id FROM stock_ledger WHERE tenant_id = $1 GROUP BY 1 ORDER BY count(*) DESC LIMIT 1`,
  );
  await timed('Item detail (movements)', 500, RUNS, async () =>
    good(await t.owner.get(`/mart/stock/${busy!.id}/movements?stationId=${station}`)),
  );
  await timed('Reorder list', null, RUNS, async () =>
    good(await t.owner.get(`/mart/reorder?stationId=${station}`)),
  );
  const today = tradingDayOf(new Date(), '06:00');
  for (const key of ['shop-stock', 'slow-movers'])
    await timed(`Report ${key}, 30 days`, null, RUNS, async () =>
      good(
        await t.owner.get(
          `/reports/${key}?from=${addDays(today, -29)}&to=${today}&stationId=${station}`,
        ),
      ),
    );

  const till = await openTill();
  let seq = 0;
  const sell = (minute: number) => async () => {
    seq += 1;
    const from = (seq * 5) % 2900;
    const made = await put(
      'mart_sales',
      minute,
      sale(
        till,
        seq,
        levels.slice(from, from + 5).map((item) => line(item.productId, '1000', '50000')),
        [cash('250000')],
        '250000',
      ),
    );
    expect(made).toMatchObject({ status: 'applied' });
  };
  await timed('Sale upload, 5 lines', 150, 20, sell(50));
  await timed('Sale upload, 5 lines, 40 minutes late', 150, 20, sell(10));

  // The manager counts and the owner approves: nobody decides a count they took part in.
  const manager = await signIn(t.baseUrl, t.world.manager.email, t.world.tenantId);
  const count = await timed('Count start (full)', 500, 1, async () =>
    good<StockCountDetail>(
      await manager.post('/mart/stock-counts', { stationId: station, kind: 'full' }),
    ),
  );
  const items = count.items.map((item) => item.productId);
  const chunks = Array.from({ length: Math.ceil(items.length / 500) }, (_, n) =>
    items.slice(n * 500, n * 500 + 500),
  );
  let chunk = 0;
  await timed('Count: 500 entries', 500, chunks.length, async () =>
    good(
      await manager.post(`/mart/stock-counts/${count.id}/entries`, {
        entries: chunks[chunk++]!.map((productId, n) => ({
          id: randomUUID(),
          productId,
          countedMilli: String(400_000 + (n % 7) * 1000),
        })),
      }),
    ),
  );
  await timed('Count: detail', 500, RUNS, async () =>
    good(await manager.get(`/mart/stock-counts/${count.id}`)),
  );
  await timed('Count: submit (full)', null, 1, async () =>
    good(await manager.post(`/mart/stock-counts/${count.id}/submit`, {})),
  );
  // The differences are worth more than the limit, so another person approves and it posts.
  const [posted] = await rows<{ status: string }>('SELECT status FROM stock_counts WHERE id = $1', [
    count.id,
  ]);
  if (posted!.status === 'pending_approval')
    await timed('Count: approve and post (full)', null, 1, async () =>
      good(
        await t.owner.post(`/mart/stock-counts/${count.id}/decide`, {
          decision: 'approve',
          reason: 'Speed check',
        }),
      ),
    );

  const ms = (n: number) => `${Math.round(n)} ms`;
  const line2 = (each: Timed) => {
    const sorted = [...each.runs].sort((a, b) => a - b);
    return `| ${each.what} | ${ms(sorted[Math.floor(sorted.length / 2)]!)} | ${ms(sorted.at(-1)!)} | ${each.target ? `under ${ms(each.target)}` : 'none'} |`;
  };
  process.stdout.write(
    [
      `${size!.items} items, ${size!.rows} ledger rows`,
      '| What | Middle | Slowest | Target |',
      '| --- | --- | --- | --- |',
      ...table.map(line2),
    ].join('\n') + '\n',
  );
});
