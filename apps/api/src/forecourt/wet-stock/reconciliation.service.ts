import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  dips,
  documents,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lte,
  products,
  shiftClosings,
  shiftClosingSegments,
  shiftNozzles,
  shifts,
  sql,
  stations,
  tankLedger,
  tanks,
  wetstockTolerances,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  dayBefore,
  daysEndingOn,
  dipThatCounts,
  effectiveGrant,
  movementsOf,
  openingDipOf,
  reconcileDay,
  stationsWithPermission,
  toleranceFor,
  type ToleranceSetting,
} from '@dip-ledger/domain';
import {
  TREND_DAYS,
  type WetStockDay,
  type WetStockDayQuery,
  type WetStockDayTank,
  type WetStockToday,
  type WetStockTodayQuery,
  type WetStockTrend,
  type WetStockTrendDay,
  type WetStockTrendQuery,
} from '@dip-ledger/contracts';
import type { TenantAuth } from '../../common/http.js';
import { anyId } from '../../common/any-id.js';
import { groupBy } from '../../common/group-by.js';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { tenantContext } from '../../staff/staff-access.js';

/**
 * WET-07, WET-08: a station's tanks on one trading day, worked out when read from the dips, the tank ledger
 * and the shifts (BR-WET-02, BR-WET-03), so a reopened shift (SHF-17), a late delivery or a transfer
 * changes it without anything being edited. Litres only, no money: a storekeeper's stock-only grant of
 * `reports.station.view` sees it.
 */
@Injectable()
export class ReconciliationService {
  constructor(@Inject(TENANT_DATABASE) private readonly db: TenantDatabase) {}

  async day(auth: TenantAuth, query: WetStockDayQuery): Promise<WetStockDay> {
    return this.atStation(auth, query.stationId, async (tx) => {
      const tanks = await reconcile(tx, query.stationId, [query.tradingDay]);
      return { ...query, tanks: tanks.map(({ days, ...tank }) => ({ ...tank, ...days[0]! })) };
    });
  }

  /**
   * WET-07, WET-08 on Home: the tanks of every station whose reports the caller may see, or of one, on this day and the
   * day before, in one set of queries: a business of 20 stations asked 40 times (ADR 0028).
   */
  async today(auth: TenantAuth, query: WetStockTodayQuery): Promise<WetStockToday> {
    const where = stationsWithPermission(auth.assignments, 'reports.station.view');
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const mine = await tx
        .select({ id: stations.id, name: stations.name })
        .from(stations)
        .where(
          and(
            isNull(stations.archivedAt),
            where === 'all' ? undefined : inArray(stations.id, where),
            query.stationId ? eq(stations.id, query.stationId) : undefined,
          ),
        )
        .orderBy(asc(stations.name), asc(stations.id));
      if (query.stationId && mine.length === 0)
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'No such station' });
      const days = [dayBefore(query.tradingDay), query.tradingDay];
      const byStation = await reconcileStations(
        tx,
        mine.map(({ id }) => id),
        days,
      );
      return {
        tradingDay: query.tradingDay,
        tanks: mine.flatMap((station) =>
          byStation.get(station.id)!.map(({ days: [before, today], ...tank }) => ({
            stationId: station.id,
            stationName: station.name,
            tank: { ...tank, ...today! },
            yesterday: trendDay(days[0]!, before!),
          })),
        ),
      };
    });
  }

  /**
   * WET-12: each tank's loss or gain on the TREND_DAYS trading days ending on `to`. TODO(PRD-GAP): a
   * tolerance changed within the 30 days. Default: every day is judged by the tolerance set now.
   */
  async trend(auth: TenantAuth, query: WetStockTrendQuery): Promise<WetStockTrend> {
    return this.atStation(auth, query.stationId, async (tx) => {
      const days = daysEndingOn(query.to, TREND_DAYS);
      const tanks = await reconcile(tx, query.stationId, days);
      return {
        stationId: query.stationId,
        from: days[0]!,
        to: query.to,
        tanks: tanks.map((tank) => ({
          tankId: tank.tankId,
          tankName: tank.tankName,
          productName: tank.productName,
          unit: tank.unit,
          toleranceBp: tank.toleranceBp,
          days: tank.days.map((day, index) => trendDay(days[index]!, day)),
        })),
      };
    });
  }

  /** ROLE-02: the station must be one this person may see reports of, in this business; else 404. */
  private atStation<T>(
    auth: TenantAuth,
    stationId: string,
    work: (tx: TenantTx) => Promise<T>,
  ): Promise<T> {
    const notFound = new NotFoundException({ code: 'NOT_FOUND', message: 'No such station' });
    if (!effectiveGrant(auth.assignments, 'reports.station.view', stationId))
      return Promise.reject(notFound);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [station] = await tx
        .select({ id: stations.id })
        .from(stations)
        .where(eq(stations.id, stationId));
      if (!station) throw notFound;
      return work(tx);
    });
  }
}

type TankDay = Omit<
  WetStockDayTank,
  'tankId' | 'tankName' | 'productId' | 'productName' | 'unit' | 'toleranceBp'
>;

const trendDay = (tradingDay: string, day: TankDay): WetStockTrendDay => ({
  tradingDay,
  varianceMilli: day.varianceMilli,
  varianceBp: day.varianceBp,
  status: day.status,
  final: day.final,
});

export type ReconciledTank = Pick<
  WetStockDayTank,
  'tankId' | 'tankName' | 'productId' | 'productName' | 'unit' | 'toleranceBp'
> & { days: TankDay[] };

/** A station's tanks on each of `days`, as reconcileStations. */
export async function reconcile(
  tx: TenantTx,
  stationId: string,
  days: string[],
  withArchived = false,
): Promise<ReconciledTank[]> {
  return (await reconcileStations(tx, [stationId], days, withArchived)).get(stationId)!;
}

/**
 * The tanks of each station on each of `days` (oldest first, consecutive), in one set of queries for all of them.
 * `withArchived` adds the tanks archived since that have a dip or a movement in those days: a report of a past day still
 * has them (RPT-04).
 */
export async function reconcileStations(
  tx: TenantTx,
  stationIds: readonly string[],
  days: string[],
  withArchived = false,
): Promise<Map<string, ReconciledTank[]>> {
  const reconciled = new Map<string, ReconciledTank[]>(stationIds.map((id) => [id, []]));
  if (stationIds.length === 0) return reconciled;
  const first = days[0]!;
  const last = days.at(-1)!;
  const everyTank = await tx
    .select({
      archivedAt: tanks.archivedAt,
      id: tanks.id,
      stationId: tanks.stationId,
      name: tanks.name,
      productId: tanks.productId,
      productName: products.name,
      unit: products.unit,
      presetKey: products.presetKey,
    })
    .from(tanks)
    .innerJoin(products, eq(products.id, tanks.productId))
    .where(
      and(
        inArray(tanks.stationId, [...stationIds]),
        withArchived ? undefined : isNull(tanks.archivedAt),
      ),
    )
    .orderBy(asc(tanks.name), asc(tanks.id));
  if (everyTank.length === 0) return reconciled;
  const tankIds = everyTank.map((tank) => tank.id);

  const dayDips = (
    await tx
      .select({
        id: dips.id,
        tankId: dips.tankId,
        purpose: dips.purpose,
        tradingDay: dips.tradingDay,
        dippedAt: dips.dippedAt,
        volumeMilli: dips.volumeMilli,
      })
      .from(dips)
      .where(
        and(
          anyId(dips.tankId, tankIds),
          gte(dips.tradingDay, dayBefore(first)),
          lte(dips.tradingDay, last),
          inArray(dips.purpose, ['opening', 'closing']),
        ),
      )
  ).map((dip) => ({ ...dip, dippedAt: dip.dippedAt.toISOString() }));
  // WET-01, NFR-22: which of these dips have a photo kept, so the Tanks page offers it beside the dip.
  const photographed = new Set(
    dayDips.length === 0
      ? []
      : (
          await tx
            .selectDistinct({ dipId: documents.entityId })
            .from(documents)
            .where(
              and(
                eq(documents.docType, 'dip_photo'),
                eq(documents.entityType, 'dip'),
                anyId(
                  documents.entityId,
                  dayDips.map((dip) => dip.id),
                ),
              ),
            )
        ).map((row) => row.dipId),
  );
  const photoOf = (dip: { id: string } | null) => (dip && photographed.has(dip.id) ? dip.id : null);

  const entries = await tx
    .select({
      tankId: tankLedger.tankId,
      tradingDay: tankLedger.tradingDay,
      entryType: tankLedger.entryType,
      quantityMilli: tankLedger.quantityMilli,
      reversesId: tankLedger.reversesId,
    })
    .from(tankLedger)
    .where(
      and(
        anyId(tankLedger.tankId, tankIds),
        gte(tankLedger.tradingDay, first),
        lte(tankLedger.tradingDay, last),
      ),
    );
  const used = new Set([...dayDips, ...entries].map((row) => row.tankId));
  const tankRows = everyTank.filter((tank) => tank.archivedAt === null || used.has(tank.id));
  const reversedIds = entries.flatMap((entry) => (entry.reversesId ? [entry.reversesId] : []));
  const reversedType = new Map(
    reversedIds.length === 0
      ? []
      : (
          await tx
            .select({ id: tankLedger.id, entryType: tankLedger.entryType })
            .from(tankLedger)
            .where(anyId(tankLedger.id, reversedIds))
        ).map((row) => [row.id, row.entryType]),
  );

  const dayShifts = await tx
    .select({ id: shifts.id, tradingDay: shifts.tradingDay, status: shifts.status })
    .from(shifts)
    .where(
      and(
        inArray(shifts.stationId, [...stationIds]),
        gte(shifts.tradingDay, first),
        lte(shifts.tradingDay, last),
      ),
    );
  const shiftDay = new Map(dayShifts.map((shift) => [shift.id, shift.tradingDay]));

  // WET-08: pump tests of the version of each shift that counts, shown beside the sales.
  const tests = await tx
    .select({
      tankId: shiftNozzles.tankId,
      shiftId: shiftNozzles.shiftId,
      returnedMilli: shiftClosingSegments.returnedMilli,
    })
    .from(shiftClosingSegments)
    .innerJoin(shiftClosings, eq(shiftClosings.id, shiftClosingSegments.closingId))
    .innerJoin(
      shiftNozzles,
      and(
        eq(shiftNozzles.shiftId, shiftClosingSegments.shiftId),
        eq(shiftNozzles.nozzleId, shiftClosingSegments.nozzleId),
      ),
    )
    .where(
      and(
        anyId(shiftClosingSegments.shiftId, [...shiftDay.keys()]),
        gt(shiftClosingSegments.returnedMilli, 0n),
        eq(
          shiftClosings.version,
          sql`(SELECT max(c.version) FROM shift_closings c WHERE c.shift_id = ${shiftClosings.shiftId})`,
        ),
      ),
    );

  // WET-07: a day is final once every shift of it on the tank is closed. TODO(PRD-GAP): does a shift whose
  // cash waits for approval hold the day? Default: yes, only `closed` counts as closed, as WET-07 says.
  const waitingIds = dayShifts.filter(({ status }) => status !== 'closed').map(({ id }) => id);
  const waiting = await tx
    .selectDistinct({ tankId: shiftNozzles.tankId, shiftId: shiftNozzles.shiftId })
    .from(shiftNozzles)
    .where(anyId(shiftNozzles.shiftId, waitingIds));

  const settings: ToleranceSetting[] = (
    await tx
      .select({
        productId: wetstockTolerances.productId,
        tankId: wetstockTolerances.tankId,
        toleranceBp: wetstockTolerances.toleranceBp,
        setAt: wetstockTolerances.setAt,
      })
      .from(wetstockTolerances)
  ).map((row) => ({ ...row, setAt: row.setAt.toISOString() }));

  const onDay = (row: { tankId: string; shiftId: string }) =>
    `${row.tankId} ${shiftDay.get(row.shiftId)!}`;
  const dipsBy = groupBy(dayDips, (dip) => dip.tankId);
  const entriesBy = groupBy(entries, (entry) => `${entry.tankId} ${entry.tradingDay}`);
  const testsBy = groupBy(tests, onDay);
  const waitingBy = groupBy(waiting, onDay);
  const text = (value: bigint | null) => (value === null ? null : value.toString());
  for (const tank of tankRows) {
    const toleranceBp = toleranceFor(tank, settings);
    const tankDips = dipsBy.get(tank.id) ?? [];
    reconciled.get(tank.stationId)!.push({
      tankId: tank.id,
      tankName: tank.name,
      productId: tank.productId,
      productName: tank.productName,
      unit: tank.unit,
      toleranceBp,
      days: days.map((tradingDay): TankDay => {
        const opening = openingDipOf(tankDips, tank.id, tradingDay);
        const closing = dipThatCounts(tankDips, tank.id, tradingDay, 'closing');
        const key = `${tank.id} ${tradingDay}`;
        const moved = movementsOf(
          (entriesBy.get(key) ?? []).map((entry) => ({
            entryType: entry.entryType,
            reversesType: entry.reversesId ? (reversedType.get(entry.reversesId) ?? null) : null,
            quantityMilli: entry.quantityMilli,
          })),
        );
        const pumpTestsMilli = (testsBy.get(key) ?? []).reduce(
          (sum, test) => sum + test.returnedMilli,
          0n,
        );
        const waitingShifts = waitingBy.get(key)?.length ?? 0;
        const day = {
          openingMilli: opening?.volumeMilli ?? null,
          ...moved,
          pumpTestsMilli,
          bulkSalesMilli: 0n,
          closingMilli: closing?.volumeMilli ?? null,
          openShifts: waitingShifts,
        };
        const result = reconcileDay(day, toleranceBp);
        return {
          openingMilli: text(day.openingMilli),
          receivedMilli: day.receivedMilli.toString(),
          transfersInMilli: day.transfersInMilli.toString(),
          meterSalesMilli: day.meterSalesMilli.toString(),
          pumpTestsMilli: day.pumpTestsMilli.toString(),
          bulkSalesMilli: '0',
          transfersOutMilli: day.transfersOutMilli.toString(),
          expectedClosingMilli: text(result.expectedClosingMilli),
          closingMilli: text(day.closingMilli),
          openingPhotoDipId: photoOf(opening),
          closingPhotoDipId: photoOf(closing),
          varianceMilli: text(result.varianceMilli),
          varianceBp: text(result.varianceBp),
          status: result.status,
          final: result.final,
          waitingShifts,
          missing: result.missing,
        };
      }),
    });
  }
  return reconciled;
}
