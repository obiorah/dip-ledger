// ADR 0023: the running position of shop stock against its only truth, the ledger. A long random mix of every
// kind of entry, many of them late and several at once, then every stored figure compared with a full replay.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  createTenantDatabase,
  eq,
  stockCountLines,
  stockEntryPositions,
  stockLedger,
  stockPositions,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import type { StockLevelRow, StockValuation } from '@dip-ledger/contracts';
import { replayStock, stockSteps, type StockEvent } from '@dip-ledger/domain';
import { tradingDayAt } from '../../src/forecourt/shifts/shift-records.js';
import { lockStationStock, postStock, type StockEntry } from '../../src/mart/stock-ledger.js';
import {
  ledgerEvents,
  positionOf,
  positionsAt,
  positionsAtMoments,
  workOutWhole,
} from '../../src/mart/stock-positions.js';
import { read, rows, tillWorld } from './till-world.js';

const t = tillWorld();
let db: TenantDatabase;
beforeAll(() => {
  db = createTenantDatabase(inject('testDatabase').appUrl);
});
afterAll(() => db?.close());

const inTenant = <T>(work: (tx: TenantTx) => Promise<T>) =>
  db.withTenant({ tenantId: t.world.tenantId, userId: null }, work);

/** A seeded generator (mulberry32), so a failure can be run again with the seed it prints. */
function random(seed: number) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let n = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n;
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
  return { chance: (p: number) => next() < p, pick: (n: number) => Math.floor(next() * n) };
}

const START = Date.now() - 20 * 86_400_000;
const minute = (n: number) => new Date(START + n * 60_000);

type Entry = Omit<StockEntry, 'tenantId' | 'tradingDay'>;
async function post(tx: TenantTx, entries: Entry[]) {
  const posted: StockEntry[] = [];
  for (const entry of entries)
    posted.push({
      ...entry,
      tenantId: t.world.tenantId,
      tradingDay: await tradingDayAt(tx, entry.occurredAt),
    });
  await postStock(tx, posted);
}
const moved = (
  stationId: string,
  productId: string,
  quantityMilli: bigint,
  occurredAt: Date,
  entryType: StockEntry['entryType'] = 'sale',
  sourceId: string = randomUUID(),
): Entry => ({ stationId, productId, quantityMilli, occurredAt, entryType, sourceId });

/** Every stored figure against a replay of the whole ledger: the unit and the millikobo. */
async function expectAsReplayed(label: string, moments: readonly Date[] = []) {
  await inTenant(async (tx) => {
    const byItem = new Map<string, StockEvent[]>();
    for (const row of await ledgerEvents(tx, eq(stockLedger.tenantId, t.world.tenantId)))
      byItem.set(row.productId, [...(byItem.get(row.productId) ?? []), row.event]);
    const stored = new Map(
      (await tx.select().from(stockEntryPositions)).map((row) => [row.entryId, row]),
    );
    const heads = await tx.select().from(stockPositions);
    expect(
      heads.filter((head) => head.stale),
      label,
    ).toEqual([]);
    let entries = 0;
    for (const [productId, events] of byItem) {
      for (const step of stockSteps(events)) {
        entries += 1;
        expect(stored.get(step.event.id), `${label}: entry ${step.event.id}`).toMatchObject({
          stationId: step.event.stationId,
          productId,
          countsAt: step.countsAt,
          onHandMilli: step.after.onHandMilli,
          averageMillikobo: step.after.averageMillikobo,
          unitCostMillikobo: step.unitCostMillikobo,
          happened: step.happened,
          valueKobo: step.valueKobo,
          revaluedKobo: step.revaluedKobo,
        });
      }
      for (const [stationId, position] of replayStock(events).stations)
        expect(
          heads.find((head) => head.stationId === stationId && head.productId === productId),
          `${label}: ${productId} now`,
        ).toMatchObject(position);
    }
    expect(stored.size, label).toBe(entries);
    for (const until of moments)
      for (const stationId of [t.world.stationId, t.world.otherStationId]) {
        const then = await positionsAt(tx, stationId, { until });
        for (const [productId, events] of byItem)
          expect(
            positionOf(then, productId),
            `${label}: ${productId} at ${until.toISOString()}`,
          ).toEqual(
            replayStock(events, until).stations.get(stationId) ?? {
              onHandMilli: 0n,
              averageMillikobo: null,
            },
          );
      }
  });
}

interface Line {
  id: string;
  productId: string;
  quantityMilli: bigint;
}
interface Transfer {
  id: string;
  from: string;
  to: string;
  at: number;
  lines: Line[];
}

const SEEDS = [20270101, 7, 424242];
const STEPS = 400;

describe('the running position of shop stock', () => {
  it.each(SEEDS)(
    'INV-01 INV-13 BR-MRT-01 after a long random mix, late and at once, every position is what a full replay gives (seed %i)',
    async (seed) => {
      const { chance, pick } = random(seed);
      const { tenantId, stationId, otherStationId, owner } = t.world;
      const places = [stationId, otherStationId];
      const items = [
        t.water,
        t.bread,
        ...(
          await rows<{ id: string }>(
            `INSERT INTO products (tenant_id, kind, name, unit, vat_status)
             SELECT $1, 'mart', 'Mixed ' || n, 'piece', 'standard' FROM generate_series(1, 2) n RETURNING id`,
          )
        ).map((row) => row.id),
      ];
      const [supplier] = await rows<{ id: string }>(
        `INSERT INTO suppliers (tenant_id, name, created_by) VALUES ($1, 'Mixed', $2) RETURNING id`,
        [tenantId, owner.userId],
      );
      const receipts: { entry: Entry; reversed: boolean }[] = [];
      const onTheWay: Transfer[] = [];
      // Sent at this very moment: nothing can arrive or be taken back before the server has the sending.
      const waiting: Transfer[] = [];
      const seen = {
        sale: 0,
        receipt: 0,
        reversal: 0,
        count: 0,
        writeOff: 0,
        sent: 0,
        arrived: 0,
        back: 0,
        opened: 0,
      };
      // BR-MRT-03: the third item is a drum and the fourth what it is sold loose as.
      const [drum, loose] = [items[2]!, items[3]!];

      /** Decides the next thing to happen now, and gives the work, so several can run at once. */
      const next = (now: number): (() => Promise<void>) => {
        // One in three was made up to a week before it reaches the server.
        const when = chance(0.33) ? Math.max(0, now - pick(7 * 1440)) : now;
        const at = minute(when);
        const place = places[pick(2)]!;
        const some = () => {
          const from = pick(items.length);
          return items.filter((_, n) => n === from || (n > from && chance(0.4)));
        };
        const kind = pick(100);
        if (kind < 5) {
          seen.opened += 1;
          const drums = BigInt(1 + pick(3)) * 1000n;
          const id = randomUUID();
          return async () => {
            await rows(
              `INSERT INTO stock_drum_openings (id, tenant_id, station_id, product_id, drums_milli, into_product_id,
                   litres_milli, opened_at, opened_by, trading_day)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $8::timestamptz::date)`,
              [id, tenantId, place, drum, drums, loose, drums * 7n, at, owner.userId],
            );
            await inTenant((tx) =>
              post(tx, [
                moved(place, drum, -drums, at, 'drum_out', id),
                moved(place, loose, drums * 7n, at, 'drum_in', id),
              ]),
            );
          };
        }
        if (kind < 42) {
          seen.sale += 1;
          const lines = some().map((item) =>
            moved(place, item, -BigInt(1 + pick(9_000)), at, chance(0.1) ? 'return' : 'sale'),
          );
          for (const line of lines) if (line.entryType === 'return') line.quantityMilli *= -1n;
          return () => inTenant((tx) => post(tx, lines));
        }
        if (kind < 58) {
          seen.receipt += 1;
          const receiptId = randomUUID();
          const lines = some().map((item) => ({
            entry: moved(place, item, BigInt(1 + pick(60_000)), at, 'receipt'),
            cost: BigInt(pick(40_000_000)),
            reversed: false,
          }));
          receipts.push(...lines);
          return async () => {
            await rows(
              `INSERT INTO goods_receipts (id, tenant_id, station_id, supplier_id, status, received_at, trading_day, received_by)
               VALUES ($1, $2, $3, $4, 'posted', $5, $5::timestamptz::date, $6)`,
              [receiptId, tenantId, place, supplier!.id, at, owner.userId],
            );
            for (const [n, { entry, cost }] of lines.entries())
              await rows(
                `INSERT INTO goods_receipt_lines (id, tenant_id, station_id, receipt_id, line_no, product_id, unit_name,
                     factor_milli, quantity_milli, base_quantity_milli, unit_cost_kobo, cost_millikobo)
                 VALUES ($1, $2, $3, $4, $5, $6, 'piece', 1000, $7, $7, 0, $8)`,
                [
                  entry.sourceId,
                  tenantId,
                  place,
                  receiptId,
                  n + 1,
                  entry.productId,
                  entry.quantityMilli,
                  cost,
                ],
              );
            await inTenant((tx) =>
              post(
                tx,
                lines.map((line) => line.entry),
              ),
            );
          };
        }
        if (kind < 63) {
          const one = receipts[pick(receipts.length || 1)];
          if (!one || one.reversed) return async () => undefined;
          one.reversed = true;
          seen.reversal += 1;
          return async () => {
            await inTenant(async (tx) => {
              const [original] = await tx
                .select({ id: stockLedger.id })
                .from(stockLedger)
                .where(eq(stockLedger.sourceId, one.entry.sourceId));
              // Received in the same moment and not here yet: then there is nothing to reverse.
              if (!original) return;
              await post(tx, [
                {
                  ...one.entry,
                  entryType: 'reversal',
                  quantityMilli: -one.entry.quantityMilli,
                  reversesId: original.id,
                },
              ]);
            });
          };
        }
        if (kind < 73) {
          seen.count += 1;
          const opening = chance(0.3);
          const lines = some().map((productId) => ({
            id: randomUUID(),
            productId,
            countedMilli: BigInt(pick(50_000)),
            costMillikobo: opening && chance(0.7) ? BigInt(pick(30_000_000)) : null,
          }));
          const countId = randomUUID();
          return async () => {
            await rows(
              `INSERT INTO stock_counts (id, tenant_id, station_id, kind, status, started_at, started_by, trading_day)
               VALUES ($1, $2, $3, 'full', 'posted', $4, $5, $4::timestamptz::date)`,
              [countId, tenantId, place, at, owner.userId],
            );
            await inTenant(async (tx) => {
              await lockStationStock(tx, [place], true);
              const before = await positionsAtMoments(
                tx,
                place,
                lines.map(({ productId }) => ({ productId, at })),
              );
              const entries: Entry[] = [];
              for (const line of lines) {
                const system = before(line.productId, at);
                const difference = line.countedMilli - system.onHandMilli;
                await tx.insert(stockCountLines).values({
                  id: line.id,
                  tenantId,
                  stationId: place,
                  countId,
                  productId: line.productId,
                  countedMilli: line.countedMilli,
                  countedAt: at,
                  systemMilli: system.onHandMilli,
                  differenceMilli: difference,
                  averageMillikobo: system.averageMillikobo,
                  costMillikobo: line.costMillikobo,
                });
                if (difference !== 0n)
                  entries.push({
                    ...moved(
                      place,
                      line.productId,
                      difference,
                      at,
                      opening && difference > 0n ? 'opening' : 'count',
                      line.id,
                    ),
                    countLineId: line.id,
                  });
              }
              await post(tx, entries);
            });
          };
        }
        if (kind < 80) {
          seen.writeOff += 1;
          const line = moved(
            place,
            items[pick(items.length)]!,
            -BigInt(1 + pick(4_000)),
            at,
            'write_off',
          );
          return () => inTenant((tx) => post(tx, [line]));
        }
        if (kind < 90 || onTheWay.length === 0) {
          seen.sent += 1;
          const to = places.find((one) => one !== place)!;
          const lines: Line[] = some().map((productId) => ({
            id: randomUUID(),
            productId,
            quantityMilli: BigInt(1 + pick(15_000)),
          }));
          const transfer = { id: randomUUID(), from: place, to, at: when, lines };
          waiting.push(transfer);
          return async () => {
            await rows(
              `INSERT INTO stock_transfers (id, tenant_id, station_id, to_station_id, status, sent_at, sent_by, trading_day)
               VALUES ($1, $2, $3, $4, 'sent', $5, $6, $5::timestamptz::date)`,
              [transfer.id, tenantId, place, to, at, owner.userId],
            );
            for (const [n, line] of lines.entries())
              await rows(
                `INSERT INTO stock_transfer_lines (id, tenant_id, station_id, transfer_id, line_no, product_id, quantity_milli)
                 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                [line.id, tenantId, place, transfer.id, n + 1, line.productId, line.quantityMilli],
              );
            await inTenant((tx) =>
              post(
                tx,
                lines.map((line) =>
                  moved(place, line.productId, -line.quantityMilli, at, 'transfer_out', line.id),
                ),
              ),
            );
          };
        }
        const [transfer] = onTheWay.splice(pick(onTheWay.length), 1);
        // Any time from just before it left (a phone with a wrong clock) to now.
        const ended = minute(transfer!.at - 30 + pick(Math.max(1, now - transfer!.at + 60)));
        if (chance(0.3)) {
          seen.back += 1;
          return () =>
            inTenant((tx) =>
              post(
                tx,
                transfer!.lines.map((line) =>
                  moved(
                    transfer!.from,
                    line.productId,
                    line.quantityMilli,
                    ended,
                    'transfer_back',
                    line.id,
                  ),
                ),
              ),
            );
        }
        seen.arrived += 1;
        const arrivalId = randomUUID();
        const lines = transfer!.lines.map((line) => ({
          id: randomUUID(),
          line,
          receivedMilli: chance(0.8) ? line.quantityMilli : BigInt(1 + pick(20_000)),
        }));
        return async () => {
          await rows(
            `INSERT INTO stock_transfer_arrivals (id, tenant_id, station_id, transfer_id, arrived_at, received_by, trading_day)
             VALUES ($1, $2, $3, $4, $5, $6, $5::timestamptz::date)`,
            [arrivalId, tenantId, transfer!.to, transfer!.id, ended, owner.userId],
          );
          for (const { id, line, receivedMilli } of lines)
            await rows(
              `INSERT INTO stock_transfer_arrival_lines (id, tenant_id, station_id, arrival_id, transfer_line_id, product_id, received_milli)
               VALUES ($1, $2, $3, $4, $5, $6, $7)`,
              [id, tenantId, transfer!.to, arrivalId, line.id, line.productId, receivedMilli],
            );
          await inTenant((tx) =>
            post(
              tx,
              lines.map(({ id, line, receivedMilli }) =>
                moved(transfer!.to, line.productId, receivedMilli, ended, 'transfer_in', id),
              ),
            ),
          );
        };
      };

      let now = 0;
      for (let step = 0; step < STEPS;) {
        // One to four at the same moment, as tills and phones do.
        const atOnce = Array.from({ length: 1 + pick(4) }, () => next(now));
        await Promise.all(atOnce.map((work) => work()));
        onTheWay.push(...waiting.splice(0));
        step += atOnce.length;
        now += pick(120);
      }
      process.stdout.write(`seed ${seed}: ${JSON.stringify(seen)}\n`);
      for (const many of Object.values(seen)) expect(many).toBeGreaterThan(5);
      const moments = Array.from({ length: 25 }, () => minute(pick(now)));
      await expectAsReplayed(`seed ${seed}`, moments);
      // BR-MRT-03: whatever came late, each drum's litres came in worth exactly what the drum was.
      const worth = await rows<{ same: boolean; missing: boolean }>(
        `SELECT i.value_kobo IS NOT DISTINCT FROM -o.value_kobo AS same, o.value_kobo IS NULL AS missing
           FROM stock_drum_openings d
           JOIN stock_ledger lo ON lo.entry_type = 'drum_out' AND lo.source_id = d.id
           JOIN stock_ledger li ON li.entry_type = 'drum_in' AND li.source_id = d.id
           JOIN stock_entry_positions o ON o.entry_id = lo.id
           JOIN stock_entry_positions i ON i.entry_id = li.id
          WHERE d.tenant_id = $1`,
      );
      expect(worth).toHaveLength(seen.opened);
      expect(worth.filter((one) => !one.same)).toEqual([]);
      expect(worth.some((one) => !one.missing)).toBe(true);
      // And the command that makes them again finds nothing to change.
      expect(await inTenant((tx) => workOutWhole(tx, items))).toBe(0);
    },
    120_000,
  );

  it('INV-01 two first sales of an item at the same moment, and twenty more, are all counted', async () => {
    const at = minute(60);
    await Promise.all(
      Array.from({ length: 22 }, (_, n) =>
        inTenant((tx) =>
          post(tx, [
            moved(t.world.stationId, n % 2 ? t.water : t.bread, -1000n, at),
            moved(t.world.stationId, n % 2 ? t.bread : t.water, -2000n, at),
          ]),
        ),
      ),
    );
    await expectAsReplayed('at once');
    const now = await inTenant((tx) => positionsAt(tx, t.world.stationId));
    expect(now.get(t.water)?.onHandMilli).toBe(-33_000n);
    expect(now.get(t.bread)?.onHandMilli).toBe(-33_000n);
  });

  it('INV-01 INV-13 an entry that reached the ledger some other way is worked in by the next read', async () => {
    await inTenant((tx) => post(tx, [moved(t.world.stationId, t.water, -1000n, minute(60))]));
    await rows(
      `INSERT INTO stock_ledger (tenant_id, station_id, product_id, quantity_milli, entry_type, source_id, occurred_at, trading_day)
       VALUES ($1, $2, $3, -4000, 'sale', gen_random_uuid(), $4, $4::timestamptz::date)`,
      [t.world.tenantId, t.world.stationId, t.water, minute(30)],
    );
    const stock = await read<StockLevelRow[]>(
      await t.owner.get(`/mart/stock?stationId=${t.world.stationId}`),
    );
    expect(stock.find((row) => row.productId === t.water)?.onHandMilli).toBe('-5000');
    await expectAsReplayed('another way');
  });

  it('INV-13 making the positions again from the ledger puts a wrong figure right, and says how many it changed', async () => {
    await inTenant((tx) =>
      post(tx, [
        moved(t.world.stationId, t.water, -1000n, minute(60)),
        moved(t.world.stationId, t.water, -1000n, minute(90)),
      ]),
    );
    await rows(
      `UPDATE stock_entry_positions SET on_hand_milli = 7 WHERE tenant_id = $1 AND counts_at = $2`,
      [t.world.tenantId, minute(60)],
    );
    await rows(`UPDATE stock_positions SET on_hand_milli = 9 WHERE tenant_id = $1`);
    expect(await inTenant((tx) => workOutWhole(tx, [t.water]))).toBe(2);
    await expectAsReplayed('made again');
    const valuation = await read<StockValuation>(
      await t.owner.get(`/mart/valuation?stationId=${t.world.stationId}`),
    );
    expect(valuation.rows.map((row) => row.onHandMilli)).toEqual(['-2000']);
  });
});
