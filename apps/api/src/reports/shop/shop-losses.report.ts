import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { sql, type TenantDatabase, type TenantTx } from '@dip-ledger/db';
import type { ReportRow } from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { namesOf } from '../../forecourt/shifts/shift-records.js';
import { freshen } from '../../mart/stock-positions.js';
import { tenantContext } from '../../staff/staff-access.js';
import { periodMoments, periodTills, TENANT, type Period } from '../margin/margin-figures.js';
import { ReportRegistry, type ReportBody, type ReportContext } from '../report-registry.js';
import { columnsFor, itemDetails, showsValues } from './shop-access.js';

/** The reasons in the order they are listed, as the Write-offs page names them. */
const REASONS: [string, string][] = [
  ['damaged', 'Damaged'],
  ['expired', 'Expired'],
  ['internal_use', 'Used at the station'],
  ['theft', 'Theft'],
  ['other', 'Other'],
];

/** A sum of values where some are not known. */
interface Value {
  kobo: bigint;
  /** Entries with no cost: never counted as ₦0. */
  missing: number;
  known: number;
}
const addTo = (sum: Value, kobo: bigint | null, count = 1) => {
  if (kobo === null) sum.missing += count;
  else {
    sum.kobo += kobo;
    sum.known += count;
  }
};
const noValue = (): Value => ({ kobo: 0n, missing: 0, known: 0 });
/** A value, or "Not recorded" when none of it is known. */
const valueText = (value: Value) =>
  value.known === 0 && value.missing > 0 ? null : value.kobo.toString();

/** RPT-08: what the shop lost: write-offs by reason, and what counts found, by item and by who counted. */
@Injectable()
export class ShopLossReports implements OnModuleInit {
  constructor(
    private readonly registry: ReportRegistry,
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
  ) {}

  onModuleInit(): void {
    const shared = { group: 'Stock', kind: 'stock', features: ['mart.pos'] } as const;
    this.registry.register({
      ...shared,
      key: 'write-offs-by-reason',
      title: 'Write-offs by reason',
      description: 'Shop goods written off as damaged, expired, used, stolen or other.',
      build: (context) => this.writeOffs(context),
    });
    this.registry.register({
      ...shared,
      key: 'count-differences-by-item',
      title: 'Count differences by item',
      description: 'What stock counts found too many or too few of.',
      build: (context) => this.differences(context, 'item'),
    });
    this.registry.register({
      ...shared,
      key: 'count-differences-by-counter',
      title: 'Count differences by counter',
      description: 'How many items each person counted, and how many were over or short.',
      build: (context) => this.differences(context, 'counter'),
    });
  }

  private writeOffs(context: ReportContext): Promise<ReportBody> {
    const values = showsValues(context);
    return this.db.withTenant(tenantContext(context.auth), async (tx) => {
      const rows: ReportRow[] = [];
      const total = noValue();
      let waiting = 0;
      for (const station of context.stations) {
        const found = await writeOffsOf(tx, station.id, context);
        waiting += found.waiting;
        const details = await itemDetails(
          tx,
          found.lines.map((line) => line.productId),
        );
        for (const [reason, label] of REASONS) {
          const own = found.lines
            .filter((line) => line.reason === reason)
            .sort((a, b) =>
              details.get(a.productId)!.name.localeCompare(details.get(b.productId)!.name),
            );
          for (const line of own) {
            const item = details.get(line.productId)!;
            total.kobo += line.value.kobo;
            total.missing += line.value.missing;
            total.known += line.value.known;
            rows.push({
              station: station.name,
              reason: label,
              item: item.name,
              times: line.times.toString(),
              quantity: line.quantityMilli.toString(),
              unit: item.unit,
              ...(values ? { value: valueText(line.value) } : {}),
            });
          }
        }
      }
      return {
        columns: columnsFor(values, [
          { key: 'station', label: 'Station', type: 'text' },
          { key: 'reason', label: 'Reason', type: 'text' },
          { key: 'item', label: 'Item', type: 'text' },
          { key: 'times', label: 'Times', type: 'count' },
          { key: 'quantity', label: 'Written off', type: 'quantity' },
          { key: 'unit', label: 'Unit', type: 'text' },
          { key: 'value', label: 'Value at cost (₦)', type: 'naira', value: true },
        ]),
        rows,
        totals: values && rows.length > 0 ? { station: 'Total', value: valueText(total) } : null,
        notes: [
          ...(waiting > 0
            ? [
                `${waiting} ${waiting === 1 ? 'write-off is' : 'write-offs are'} waiting for approval and not in these figures.`,
              ]
            : []),
          'Damaged goods a customer brought back are in from the day they came back: they never go back on the shelf.',
          ...missingNote(values, total),
        ],
      };
    });
  }

  private differences(context: ReportContext, by: 'item' | 'counter'): Promise<ReportBody> {
    const values = showsValues(context);
    return this.db.withTenant(tenantContext(context.auth), async (tx) => {
      const rows: ReportRow[] = [];
      const total = noValue();
      for (const station of context.stations) {
        const lines = await countLinesOf(tx, station.id, context);
        const details = await itemDetails(
          tx,
          lines.map((line) => line.productId),
        );
        const nameOf = await namesOf(
          tx,
          lines.flatMap((line) => line.counters),
        );
        const groups = new Map<string, { title: string; lines: CountLine[] }>();
        for (const line of lines) {
          const key = by === 'item' ? line.productId : line.counters.join();
          const title =
            by === 'item'
              ? details.get(line.productId)!.name
              : line.counters
                  .map((id) => nameOf(id) ?? 'Someone who left')
                  .sort((a, b) => a.localeCompare(b))
                  .join(' and ');
          const held = groups.get(key);
          if (held) held.lines.push(line);
          else groups.set(key, { title, lines: [line] });
        }
        for (const [key, group] of [...groups].sort(
          ([a, one], [b, two]) => one.title.localeCompare(two.title) || a.localeCompare(b),
        )) {
          const short = group.lines.filter((line) => line.differenceMilli < 0n);
          const over = group.lines.filter((line) => line.differenceMilli > 0n);
          // By item, only those with a difference: a full count of a shop is mostly right.
          if (by === 'item' && short.length + over.length === 0) continue;
          const value = noValue();
          for (const line of group.lines)
            if (line.differenceMilli !== 0n || line.valueKobo !== null) {
              addTo(value, line.valueKobo);
              addTo(total, line.valueKobo);
            }
          const sum = (of: CountLine[]) =>
            of.reduce((all, line) => all + line.differenceMilli, 0n).toString();
          rows.push({
            station: station.name,
            ...(by === 'item'
              ? {
                  item: group.title,
                  counts: group.lines.length.toString(),
                  short: sum(short),
                  over: sum(over),
                  net: sum(group.lines),
                  unit: details.get(key)!.unit,
                }
              : {
                  counter: group.title,
                  counts: group.lines.length.toString(),
                  short: short.length.toString(),
                  over: over.length.toString(),
                  right: (group.lines.length - short.length - over.length).toString(),
                }),
            ...(values ? { value: valueText(value) } : {}),
          });
        }
      }
      return {
        columns: columnsFor(values, [
          { key: 'station', label: 'Station', type: 'text' },
          ...(by === 'item'
            ? ([
                { key: 'item', label: 'Item', type: 'text' },
                { key: 'counts', label: 'Times counted', type: 'count' },
                { key: 'short', label: 'Short', type: 'quantity' },
                { key: 'over', label: 'Over', type: 'quantity' },
                { key: 'net', label: 'Difference', type: 'quantity' },
                { key: 'unit', label: 'Unit', type: 'text' },
              ] as const)
            : ([
                { key: 'counter', label: 'Counted by', type: 'text' },
                { key: 'counts', label: 'Items counted', type: 'count' },
                { key: 'right', label: 'Right', type: 'count' },
                { key: 'short', label: 'Short', type: 'count' },
                { key: 'over', label: 'Over', type: 'count' },
              ] as const)),
          { key: 'value', label: 'Value of the difference (₦)', type: 'naira', value: true },
        ]),
        rows,
        totals: values && rows.length > 0 ? { station: 'Total', value: valueText(total) } : null,
        notes: [
          'Posted counts only, on the day each item was counted. A sale or delivery that arrived late has already corrected them. First stock entered by an opening count is not a difference.',
          ...(by === 'counter'
            ? [
                'The person whose figure stood. When two people count the same items, both are named. A difference is not proof of a mistake by who counted.',
              ]
            : []),
          ...missingNote(values, total),
        ],
      };
    });
  }
}

const missingNote = (values: boolean, { missing }: Value) =>
  values && missing > 0
    ? [`Cost missing on ${missing} ${missing === 1 ? 'entry' : 'entries'}: not in the value.`]
    : [];

interface WriteOffLine {
  productId: string;
  reason: string;
  times: number;
  quantityMilli: bigint;
  value: Value;
}

/**
 * INV-07, POS-09: the station's write-offs by reason and item, as the profit and loss counts them (ADR 0024): one that
 * is posted on the day the goods were lost, at the average then; damaged goods brought back on their till's day, at
 * what they had cost when they were sold, whether or not their write-off is approved yet.
 */
async function writeOffsOf(
  tx: TenantTx,
  stationId: string,
  period: Period,
): Promise<{ lines: WriteOffLine[]; waiting: number }> {
  await freshen(tx, stationId);
  const moments = await periodMoments(tx, period);
  const between = (column: 'e.counts_at' | 'w.requested_at') =>
    sql`${sql.raw(column)} >= ${moments.from.toISOString()}::timestamptz AND ${sql.raw(column)} < ${moments.to.toISOString()}::timestamptz`;
  const { rows } = await tx.execute<{
    product_id: string;
    reason: string;
    quantity: string;
    value: string | null;
    known: string;
    times: string;
  }>(sql`
    WITH tills AS (${periodTills(stationId, period)}),
    lost AS (
      SELECT w.product_id, w.reason, w.quantity_milli AS quantity, -e.value_kobo::numeric AS value
        FROM stock_write_offs w
        JOIN stock_ledger g ON g.tenant_id = w.tenant_id AND g.entry_type = 'write_off' AND g.source_id = w.id
        JOIN stock_entry_positions e ON e.entry_id = g.id
       WHERE w.tenant_id = ${TENANT} AND w.station_id = ${stationId} AND ${between('e.counts_at')}
      UNION ALL
      SELECT l.product_id, 'damaged', l.base_quantity_milli,
             div(l.base_quantity_milli::numeric * sold.unit_cost_millikobo + 500000, 1000000)
        FROM mart_returns r
        JOIN tills ON tills.id = r.till_session_id
        JOIN mart_return_lines l ON l.tenant_id = r.tenant_id AND l.return_id = r.id
        LEFT JOIN stock_ledger g ON g.tenant_id = l.tenant_id AND g.entry_type = 'sale' AND g.source_id = l.sale_line_id
        LEFT JOIN stock_entry_positions sold ON sold.entry_id = g.id
       WHERE r.tenant_id = ${TENANT} AND l.condition = 'damaged')
    SELECT product_id, reason, sum(quantity)::text AS quantity, sum(value)::text AS value,
           count(value)::text AS known, count(*)::text AS times
      FROM lost GROUP BY product_id, reason`);
  const { rows: waiting } = await tx.execute<{ count: string }>(sql`
    SELECT count(*)::text AS count FROM stock_write_offs w
     WHERE w.tenant_id = ${TENANT} AND w.station_id = ${stationId} AND w.status = 'pending_approval'
       AND w.return_line_id IS NULL AND ${between('w.requested_at')}`);
  return {
    lines: rows.map((row) => ({
      productId: row.product_id,
      reason: row.reason,
      times: Number(row.times),
      quantityMilli: BigInt(row.quantity),
      value: {
        kobo: BigInt(row.value ?? 0),
        known: Number(row.known),
        missing: Number(row.times) - Number(row.known),
      },
    })),
    waiting: Number(waiting[0]!.count),
  };
}

interface CountLine {
  productId: string;
  /** Who counted it: whoever's figure stood, or both of a double count that agreed. In id order. */
  counters: string[];
  differenceMilli: bigint;
  /** At the average when it was counted, signed; null when the difference has no cost. */
  valueKobo: bigint | null;
}

/**
 * INV-06, BR-MRT-05: each item of the posted counts, by the moment it was counted, with its difference as it stands now:
 * what the count posted, and what later uploads from before the count corrected.
 */
async function countLinesOf(tx: TenantTx, stationId: string, period: Period): Promise<CountLine[]> {
  await freshen(tx, stationId);
  const moments = await periodMoments(tx, period);
  const { rows } = await tx.execute<{
    product_id: string;
    counters: string[];
    difference: string;
    value: string | null;
  }>(sql`
    SELECT l.product_id, who.counters, coalesce(d.difference, 0)::text AS difference,
           CASE WHEN d.missing > 0 THEN NULL ELSE coalesce(d.value, 0)::text END AS value
      FROM stock_count_lines l
      JOIN stock_counts c ON c.tenant_id = l.tenant_id AND c.id = l.count_id
      LEFT JOIN (
        SELECT g.count_line_id, sum(g.quantity_milli) AS difference, sum(e.value_kobo) AS value,
               count(*) FILTER (WHERE e.value_kobo IS NULL) AS missing
          FROM stock_ledger g JOIN stock_entry_positions e ON e.entry_id = g.id
         WHERE g.tenant_id = ${TENANT} AND g.station_id = ${stationId}
           AND g.entry_type IN ('count', 'count_correction')
         GROUP BY g.count_line_id) d ON d.count_line_id = l.id
      CROSS JOIN LATERAL (
        -- As countItemOutcome: a recount stands over the count; two agreeing people of a double count both stand.
        SELECT array_agg(DISTINCT e.counted_by::text ORDER BY e.counted_by::text) AS counters FROM (
          SELECT x.counted_by, x.round, x.counted_at, x.id,
                 row_number() OVER (ORDER BY x.round DESC, x.counted_at DESC, x.id DESC) AS nth,
                 max(x.round) OVER () AS last_round
            FROM stock_count_entries x
           WHERE x.tenant_id = l.tenant_id AND x.count_id = l.count_id AND x.product_id = l.product_id) e
         WHERE e.nth = 1 OR (c.double_count AND e.last_round = 1)) who
     WHERE l.tenant_id = ${TENANT} AND l.station_id = ${stationId}
       AND l.counted_at >= ${moments.from.toISOString()}::timestamptz
       AND l.counted_at < ${moments.to.toISOString()}::timestamptz`);
  return rows.map((row) => ({
    productId: row.product_id,
    counters: row.counters ?? [],
    differenceMilli: BigInt(row.difference),
    valueKobo: row.value === null ? null : BigInt(row.value),
  }));
}
