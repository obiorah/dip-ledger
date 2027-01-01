import {
  and,
  gte,
  inArray,
  lodgementDays,
  lodgementReversals,
  lte,
  sql,
  stations,
  type TenantTx,
} from '@dip-ledger/db';
import {
  cashToLodge,
  lodgementLines,
  notFinalParts,
  runningStart,
  type LodgementLine,
} from '@dip-ledger/domain';
import { dailyFigures } from '../reports/daily-figures.js';

export interface StationLodgementDay extends LodgementLine {
  stationId: string;
  tradingDay: string;
  /** RPT-13's cash to lodge; null while no drawer of the day is counted. */
  toLodgeKobo: bigint | null;
  declaredKobo: bigint;
  cashExpensesPaidKobo: bigint;
  lodgedKobo: bigint;
  /** Whether a lodgement is recorded for the day: without one, what was lodged is not recorded, never ₦0. */
  lodgementRecorded: boolean;
  notFinal: string[];
}

export interface RunningTotal {
  stationId: string;
  startDay: string | null;
  setDay: string | null;
  /** The station's differences from its start day until the day before `from`; null when there is no such day. */
  broughtForwardKobo: bigint | null;
}

/** A lodgement that was not reversed. */
const STANDS = sql`NOT EXISTS (SELECT 1 FROM ${lodgementReversals}
  WHERE ${lodgementReversals.lodgementId} = ${lodgementDays.lodgementId})`;

/**
 * RPT-09: where each station's running total starts, and what it was the day before `from`. The days before are added
 * up in the database: the same counts as dailyFigures (the last count of a shift's last closing, the last count of a
 * mart till), through the same cashToLodge.
 */
export async function runningTotals(
  tx: TenantTx,
  of: { stationIds: readonly string[]; from: string },
): Promise<RunningTotal[]> {
  const stationIds = [...of.stationIds];
  if (stationIds.length === 0) return [];
  const set = await tx
    .select({ id: stations.id, day: stations.lodgementsStart })
    .from(stations)
    .where(inArray(stations.id, stationIds));
  const first = await tx
    .select({
      id: lodgementDays.stationId,
      day: sql<string>`min(${lodgementDays.coveredDay})::text`,
    })
    .from(lodgementDays)
    .where(and(inArray(lodgementDays.stationId, stationIds), STANDS))
    .groupBy(lodgementDays.stationId);
  const firstOf = new Map(first.map((row) => [row.id, row.day]));
  const starts = set.map(({ id: stationId, day: setDay }) => {
    const startDay = runningStart(firstOf.get(stationId) ?? null, setDay);
    return { stationId, startDay, setDay };
  });
  const before = starts.flatMap(({ stationId, startDay }) =>
    startDay !== null && startDay < of.from ? [{ stationId, startDay }] : [],
  );
  const differences = await differencesBefore(tx, before, of.from);
  return starts.map((start) => ({
    ...start,
    broughtForwardKobo: differences.get(start.stationId) ?? null,
  }));
}

/**
 * Lodged less to lodge of each of these stations, over the days from its start until just before `until`. All of them in
 * one reading of their counts: after a year, going from shift to shift to its last count takes twice as long (ADR 0028).
 */
async function differencesBefore(
  tx: TenantTx,
  starts: readonly { stationId: string; startDay: string }[],
  until: string,
): Promise<Map<string, bigint>> {
  if (starts.length === 0) return new Map();
  const ids = sql`${sql.param(starts.map(({ stationId }) => stationId))}::uuid[]`;
  const days = sql`${sql.param(starts.map(({ startDay }) => startDay))}::date[]`;
  const { rows } = await tx.execute<{
    station_id: string;
    shifts: string;
    tills: string;
    floats: string;
    lodged: string;
  }>(sql`
    WITH start AS (SELECT * FROM unnest(${ids}, ${days}) AS u(station_id, day)),
    shift_cash AS (
      SELECT station_id, sum(kobo) AS kobo FROM (
        SELECT DISTINCT ON (s.id) s.station_id, d.declared_cash_kobo AS kobo
          FROM start JOIN shifts s ON s.station_id = start.station_id AND s.trading_day >= start.day
          JOIN shift_closings c ON c.shift_id = s.id
          LEFT JOIN shift_declarations d ON d.closing_id = c.id
         WHERE s.status <> 'open' AND s.trading_day < ${until}
         ORDER BY s.id, c.version DESC, d.attempt DESC NULLS LAST) last GROUP BY station_id),
    till_cash AS (
      SELECT station_id, sum(kobo) AS kobo, sum(float_kobo) AS float_kobo FROM (
        SELECT DISTINCT ON (t.id) t.station_id, c.declared_cash_kobo AS kobo, c.opening_float_kobo AS float_kobo
          FROM start JOIN till_sessions t ON t.station_id = start.station_id AND t.trading_day >= start.day
          JOIN till_closings c ON c.till_session_id = t.id
         WHERE t.shift_id IS NULL AND t.trading_day < ${until}
         ORDER BY t.id, c.attempt DESC) last GROUP BY station_id),
    lodged AS (
      SELECT ${lodgementDays.stationId} AS station_id, sum(${lodgementDays.amountKobo}) AS kobo
        FROM start JOIN ${lodgementDays} ON ${lodgementDays.stationId} = start.station_id
         AND ${lodgementDays.coveredDay} >= start.day
       WHERE ${lodgementDays.coveredDay} < ${until} AND ${STANDS} GROUP BY 1)
    SELECT start.station_id, coalesce(shift_cash.kobo, 0)::text AS shifts, coalesce(till_cash.kobo, 0)::text AS tills,
           coalesce(till_cash.float_kobo, 0)::text AS floats, coalesce(lodged.kobo, 0)::text AS lodged
      FROM start LEFT JOIN shift_cash USING (station_id) LEFT JOIN till_cash USING (station_id) LEFT JOIN lodged USING (station_id)`);
  return new Map(
    rows.map((sums) => {
      const { toLodgeKobo } = cashToLodge(
        [
          { declaredCashKobo: BigInt(sums.shifts) },
          { declaredCashKobo: BigInt(sums.tills), openingFloatKobo: BigInt(sums.floats) },
        ],
        [],
      );
      return [sums.station_id, BigInt(sums.lodged) - toLodgeKobo];
    }),
  );
}

/**
 * RPT-09: what each station had to lodge on each day, what was lodged for it, the difference and the station's running
 * total, which `totals` starts. By station as given, then by day. The Bank page and the report both read this.
 */
export async function lodgementDaysOf(
  tx: TenantTx,
  of: { stationIds: readonly string[]; from: string; to: string },
  totals: readonly RunningTotal[] = [],
): Promise<StationLodgementDay[]> {
  const stationIds = [...of.stationIds];
  if (stationIds.length === 0) return [];
  const read = await dailyFigures(tx, of);
  const lodged = await tx
    .select({
      stationId: lodgementDays.stationId,
      day: lodgementDays.coveredDay,
      kobo: sql<string>`sum(${lodgementDays.amountKobo})`,
    })
    .from(lodgementDays)
    .where(
      and(
        inArray(lodgementDays.stationId, stationIds),
        gte(lodgementDays.coveredDay, of.from),
        lte(lodgementDays.coveredDay, of.to),
        STANDS,
      ),
    )
    .groupBy(lodgementDays.stationId, lodgementDays.coveredDay);
  const koboOf = new Map(lodged.map((row) => [`${row.stationId} ${row.day}`, BigInt(row.kobo)]));
  const totalOf = new Map(totals.map((total) => [total.stationId, total]));
  return stationIds.flatMap((stationId) =>
    lodgementLines(
      read
        .filter((day) => day.stationId === stationId)
        .sort((a, b) => a.tradingDay.localeCompare(b.tradingDay))
        .map(({ tradingDay, figures }) => ({
          stationId,
          tradingDay,
          toLodgeKobo: figures.lodge.counted > 0 ? figures.lodge.toLodgeKobo : null,
          declaredKobo: figures.lodge.declaredKobo,
          cashExpensesPaidKobo: figures.lodge.cashExpensesPaidKobo,
          lodgedKobo: koboOf.get(`${stationId} ${tradingDay}`) ?? 0n,
          lodgementRecorded: koboOf.has(`${stationId} ${tradingDay}`),
          notFinal: notFinalParts(figures),
        })),
      {
        startDay: totalOf.get(stationId)?.startDay ?? null,
        broughtForwardKobo: totalOf.get(stationId)?.broughtForwardKobo ?? 0n,
      },
    ),
  );
}
