import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  dips,
  eq,
  inArray,
  isNull,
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
  dipThatCounts,
  effectiveGrant,
  movementsOf,
  openingDipOf,
  reconcileDay,
  toleranceFor,
  type ToleranceSetting,
} from '@dip-ledger/domain';
import type { WetStockDay, WetStockDayQuery } from '@dip-ledger/contracts';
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
    const notFound = new NotFoundException({ code: 'NOT_FOUND', message: 'No such station' });
    if (!effectiveGrant(auth.assignments, 'reports.station.view', query.stationId)) throw notFound;
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [station] = await tx
        .select({ id: stations.id })
        .from(stations)
        .where(eq(stations.id, query.stationId));
      if (!station) throw notFound;
      return { ...query, tanks: await reconcile(tx, query.stationId, query.tradingDay) };
    });
  }
}

export async function reconcile(tx: TenantTx, stationId: string, tradingDay: string) {
  const tankRows = await tx
    .select({
      id: tanks.id,
      name: tanks.name,
      productId: tanks.productId,
      productName: products.name,
      unit: products.unit,
      presetKey: products.presetKey,
    })
    .from(tanks)
    .innerJoin(products, eq(products.id, tanks.productId))
    .where(and(eq(tanks.stationId, stationId), isNull(tanks.archivedAt)))
    .orderBy(asc(tanks.name), asc(tanks.id));
  if (tankRows.length === 0) return [];

  const dayDips = (
    await tx
      .select({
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
          inArray(dips.tradingDay, [dayBefore(tradingDay), tradingDay]),
          inArray(dips.purpose, ['opening', 'closing']),
        ),
      )
  ).map((dip) => ({ ...dip, dippedAt: dip.dippedAt.toISOString() }));

  const entries = await tx
    .select({
      tankId: tankLedger.tankId,
      entryType: tankLedger.entryType,
      quantityMilli: tankLedger.quantityMilli,
      reversesId: tankLedger.reversesId,
    })
    .from(tankLedger)
    .where(and(eq(tankLedger.stationId, stationId), eq(tankLedger.tradingDay, tradingDay)));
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
    .select({ tankId: shiftNozzles.tankId, returnedMilli: shiftClosingSegments.returnedMilli })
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
        eq(shifts.tradingDay, tradingDay),
        eq(
          shiftClosings.version,
          sql`(SELECT max(c.version) FROM shift_closings c WHERE c.shift_id = ${shiftClosings.shiftId})`,
        ),
      ),
    );

  // WET-07: a day is final once every shift of it on the tank is closed. TODO(PRD-GAP): does a shift whose
  // cash waits for approval hold the day? Default: yes, only `closed` counts as closed, as WET-07 says.
  const waiting = await tx
    .selectDistinct({ tankId: shiftNozzles.tankId, shiftId: shifts.id })
    .from(shiftNozzles)
    .innerJoin(shifts, eq(shifts.id, shiftNozzles.shiftId))
    .where(
      and(
        eq(shifts.stationId, stationId),
        eq(shifts.tradingDay, tradingDay),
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

  return tankRows.map((tank) => {
    const opening = openingDipOf(dayDips, tank.id, tradingDay);
    const closing = dipThatCounts(dayDips, tank.id, tradingDay, 'closing');
    const moved = movementsOf(
      entries
        .filter((entry) => entry.tankId === tank.id)
        .map((entry) => ({
          entryType: entry.entryType,
          reversesType: entry.reversesId ? (reversedType.get(entry.reversesId) ?? null) : null,
          quantityMilli: entry.quantityMilli,
        })),
    );
    const pumpTestsMilli = tests
      .filter((test) => test.tankId === tank.id)
      .reduce((sum, test) => sum + test.returnedMilli, 0n);
    const waitingShifts = waiting.filter((row) => row.tankId === tank.id).length;
    const toleranceBp = toleranceFor(tank, settings);
    const day = {
      openingMilli: opening?.volumeMilli ?? null,
      ...moved,
      pumpTestsMilli,
      bulkSalesMilli: 0n,
      closingMilli: closing?.volumeMilli ?? null,
      openShifts: waitingShifts,
    };
    const result = reconcileDay(day, toleranceBp);
    const text = (value: bigint | null) => (value === null ? null : value.toString());
    return {
      tankId: tank.id,
      tankName: tank.name,
      productId: tank.productId,
      productName: tank.productName,
      unit: tank.unit,
      openingMilli: text(day.openingMilli),
      receivedMilli: day.receivedMilli.toString(),
      transfersInMilli: day.transfersInMilli.toString(),
      meterSalesMilli: day.meterSalesMilli.toString(),
      pumpTestsMilli: day.pumpTestsMilli.toString(),
      bulkSalesMilli: '0',
      transfersOutMilli: day.transfersOutMilli.toString(),
      expectedClosingMilli: text(result.expectedClosingMilli),
      closingMilli: text(day.closingMilli),
      varianceMilli: text(result.varianceMilli),
      varianceBp: text(result.varianceBp),
      toleranceBp,
      status: result.status,
      final: result.final,
      waitingShifts,
      missing: result.missing,
    };
  });
}
