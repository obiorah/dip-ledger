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
  const totals: RunningTotal[] = [];
  for (const { id: stationId, day: setDay } of set) {
    const startDay = runningStart(firstOf.get(stationId) ?? null, setDay);
    const before = startDay !== null && startDay < of.from;
    totals.push({
      stationId,
      startDay,
      setDay,
      broughtForwardKobo: before ? await differenceBetween(tx, stationId, startDay, of.from) : null,
    });
  }
  return totals;
}

/** Lodged less to lodge over the days from `from` until just before `until`. */
async function differenceBetween(
  tx: TenantTx,
  stationId: string,
  from: string,
  until: string,
): Promise<bigint> {
  const { rows } = await tx.execute<{
    shifts: string;
    tills: string;
    floats: string;
    lodged: string;
  }>(sql`
    SELECT
      (SELECT coalesce(sum(count.kobo), 0) FROM shifts s
         CROSS JOIN LATERAL (SELECT c.id FROM shift_closings c WHERE c.tenant_id = s.tenant_id AND c.shift_id = s.id
           ORDER BY c.version DESC LIMIT 1) closing
         CROSS JOIN LATERAL (SELECT d.declared_cash_kobo AS kobo FROM shift_declarations d
           WHERE d.tenant_id = s.tenant_id AND d.closing_id = closing.id ORDER BY d.attempt DESC LIMIT 1) count
        WHERE s.station_id = ${stationId} AND s.status <> 'open'
          AND s.trading_day >= ${from} AND s.trading_day < ${until})::text AS shifts,
      coalesce(till.kobo, 0)::text AS tills,
      coalesce(till.float_kobo, 0)::text AS floats,
      (SELECT coalesce(sum(${lodgementDays.amountKobo}), 0) FROM ${lodgementDays}
        WHERE ${lodgementDays.stationId} = ${stationId} AND ${lodgementDays.coveredDay} >= ${from}
          AND ${lodgementDays.coveredDay} < ${until} AND ${STANDS})::text AS lodged
    FROM (SELECT sum(count.kobo) AS kobo, sum(count.float_kobo) AS float_kobo FROM till_sessions t
       CROSS JOIN LATERAL (SELECT c.declared_cash_kobo AS kobo, c.opening_float_kobo AS float_kobo FROM till_closings c
         WHERE c.tenant_id = t.tenant_id AND c.till_session_id = t.id ORDER BY c.attempt DESC LIMIT 1) count
      WHERE t.station_id = ${stationId} AND t.shift_id IS NULL
        AND t.trading_day >= ${from} AND t.trading_day < ${until}) till`);
  const sums = rows[0]!;
  const { toLodgeKobo } = cashToLodge(
    [
      { declaredCashKobo: BigInt(sums.shifts) },
      { declaredCashKobo: BigInt(sums.tills), openingFloatKobo: BigInt(sums.floats) },
    ],
    [],
  );
  return BigInt(sums.lodged) - toLodgeKobo;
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
