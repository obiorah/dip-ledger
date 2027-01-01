import {
  and,
  eq,
  gte,
  inArray,
  lodgementDays,
  lodgementReversals,
  lodgements,
  lte,
  sql,
  type TenantTx,
} from '@dip-ledger/db';
import { lodgementLines, notFinalParts, type LodgementLine } from '@dip-ledger/domain';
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

/**
 * RPT-09: what each station had to lodge on each day, what was lodged for it, the difference and the station's running
 * total. By station as given, then by day. The Bank page and the report both read this.
 */
export async function lodgementDaysOf(
  tx: TenantTx,
  of: { stationIds: readonly string[]; from: string; to: string },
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
    .innerJoin(lodgements, eq(lodgements.id, lodgementDays.lodgementId))
    .leftJoin(lodgementReversals, eq(lodgementReversals.lodgementId, lodgements.id))
    .where(
      and(
        inArray(lodgementDays.stationId, stationIds),
        gte(lodgementDays.coveredDay, of.from),
        lte(lodgementDays.coveredDay, of.to),
        sql`${lodgementReversals.id} IS NULL`,
      ),
    )
    .groupBy(lodgementDays.stationId, lodgementDays.coveredDay);
  const koboOf = new Map(lodged.map((row) => [`${row.stationId} ${row.day}`, BigInt(row.kobo)]));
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
    ),
  );
}
