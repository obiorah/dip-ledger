import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  dips,
  documents,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  ne,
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
  toleranceFor,
  type ToleranceSetting,
} from '@dip-ledger/domain';
import {
  TREND_DAYS,
  type WetStockDay,
  type WetStockDayQuery,
  type WetStockDayTank,
  type WetStockTrend,
  type WetStockTrendQuery,
} from '@dip-ledger/contracts';
import type { TenantAuth } from '../../common/http.js';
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
          days: tank.days.map((day, index) => ({
            tradingDay: days[index]!,
            varianceMilli: day.varianceMilli,
            varianceBp: day.varianceBp,
            status: day.status,
            final: day.final,
          })),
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

/**
 * A station's tanks on each of `days` (oldest first, consecutive), in one set of queries. `withArchived` adds the tanks
 * archived since that have a dip or a movement in those days: a report of a past day still has them (RPT-04).
 */
export async function reconcile(
  tx: TenantTx,
  stationId: string,
  days: string[],
  withArchived = false,
): Promise<
  (Pick<
    WetStockDayTank,
    'tankId' | 'tankName' | 'productId' | 'productName' | 'unit' | 'toleranceBp'
  > & { days: TankDay[] })[]
> {
  const first = days[0]!;
  const last = days.at(-1)!;
  const everyTank = await tx
    .select({
      archivedAt: tanks.archivedAt,
      id: tanks.id,
      name: tanks.name,
      productId: tanks.productId,
      productName: products.name,
      unit: products.unit,
      presetKey: products.presetKey,
    })
    .from(tanks)
    .innerJoin(products, eq(products.id, tanks.productId))
    .where(and(eq(tanks.stationId, stationId), withArchived ? undefined : isNull(tanks.archivedAt)))
    .orderBy(asc(tanks.name), asc(tanks.id));
  if (everyTank.length === 0) return [];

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
          eq(dips.stationId, stationId),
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
                inArray(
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
        eq(tankLedger.stationId, stationId),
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
            .where(inArray(tankLedger.id, reversedIds))
        ).map((row) => [row.id, row.entryType]),
  );

  // WET-08: pump tests of the version of each shift that counts, shown beside the sales.
  const tests = await tx
    .select({
      tankId: shiftNozzles.tankId,
      tradingDay: shifts.tradingDay,
      returnedMilli: shiftClosingSegments.returnedMilli,
    })
    .from(shiftClosingSegments)
    .innerJoin(shiftClosings, eq(shiftClosings.id, shiftClosingSegments.closingId))
    .innerJoin(shifts, eq(shifts.id, shiftClosingSegments.shiftId))
    .innerJoin(
      shiftNozzles,
      and(
        eq(shiftNozzles.shiftId, shiftClosingSegments.shiftId),
        eq(shiftNozzles.nozzleId, shiftClosingSegments.nozzleId),
      ),
    )
    .where(
      and(
        eq(shifts.stationId, stationId),
        gte(shifts.tradingDay, first),
        lte(shifts.tradingDay, last),
        eq(
          shiftClosings.version,
          sql`(SELECT max(c.version) FROM shift_closings c WHERE c.shift_id = ${shiftClosings.shiftId})`,
        ),
      ),
    );

  // WET-07: a day is final once every shift of it on the tank is closed. TODO(PRD-GAP): does a shift whose
  // cash waits for approval hold the day? Default: yes, only `closed` counts as closed, as WET-07 says.
  const waiting = await tx
    .selectDistinct({
      tankId: shiftNozzles.tankId,
      tradingDay: shifts.tradingDay,
      shiftId: shifts.id,
    })
    .from(shiftNozzles)
    .innerJoin(shifts, eq(shifts.id, shiftNozzles.shiftId))
    .where(
      and(
        eq(shifts.stationId, stationId),
        gte(shifts.tradingDay, first),
        lte(shifts.tradingDay, last),
        ne(shifts.status, 'closed'),
      ),
    );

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

  const text = (value: bigint | null) => (value === null ? null : value.toString());
  return tankRows.map((tank) => {
    const toleranceBp = toleranceFor(tank, settings);
    return {
      tankId: tank.id,
      tankName: tank.name,
      productId: tank.productId,
      productName: tank.productName,
      unit: tank.unit,
      toleranceBp,
      days: days.map((tradingDay): TankDay => {
        const opening = openingDipOf(dayDips, tank.id, tradingDay);
        const closing = dipThatCounts(dayDips, tank.id, tradingDay, 'closing');
        const moved = movementsOf(
          entries
            .filter((entry) => entry.tankId === tank.id && entry.tradingDay === tradingDay)
            .map((entry) => ({
              entryType: entry.entryType,
              reversesType: entry.reversesId ? (reversedType.get(entry.reversesId) ?? null) : null,
              quantityMilli: entry.quantityMilli,
            })),
        );
        const pumpTestsMilli = tests
          .filter((test) => test.tankId === tank.id && test.tradingDay === tradingDay)
          .reduce((sum, test) => sum + test.returnedMilli, 0n);
        const waitingShifts = waiting.filter(
          (row) => row.tankId === tank.id && row.tradingDay === tradingDay,
        ).length;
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
    };
  });
}
