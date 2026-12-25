import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import {
  and,
  asc,
  devices,
  eq,
  fuelSales,
  fuelSaleVoids,
  inArray,
  isNull,
  max,
  products,
  pumps,
  nozzles,
  shiftNozzles,
  shifts,
  stations,
  type TenantDatabase,
} from '@dip-ledger/db';
import {
  dayTotals,
  effectiveGrant,
  isLateSync,
  nonCashFromSales,
  stationsWithPermission,
  type DayTotals,
  type ShiftFigures,
} from '@dip-ledger/domain';
import type {
  Overview,
  OverviewShift,
  OverviewTotals,
  ShiftDay,
  ShiftReport,
} from '@dip-ledger/contracts';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { ShiftReportsService } from '../forecourt/shifts/shift-reports.service.js';
import { namesOf, tradingDayAt } from '../forecourt/shifts/shift-records.js';
import { tenantContext } from '../staff/staff-access.js';

/**
 * RPT-01, RPT-14 (web redesign part A, README section 10): a trading day across the stations whose cash reports
 * the caller may read. A shift that has closed brings the figures of its shift report, read through the same
 * service, so the two always agree to the kobo.
 */
@Injectable()
export class OverviewService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly reports: ShiftReportsService,
  ) {}

  async day(auth: TenantAuth, tradingDay: string | undefined, now = new Date()): Promise<Overview> {
    const where = stationsWithPermission(auth.assignments, 'reports.station.view');
    const { day, mine } = await this.db.withTenant(tenantContext(auth), async (tx) => {
      const day = tradingDay ?? (await tradingDayAt(tx, now));
      const listed = await tx
        .select({ id: stations.id, name: stations.name })
        .from(stations)
        .where(
          and(
            isNull(stations.archivedAt),
            where === 'all' ? undefined : inArray(stations.id, where),
          ),
        )
        .orderBy(asc(stations.name), asc(stations.id));
      // A storekeeper's reports are of stock, not of cash (as shift-reports.service.ts).
      const mine = listed.filter(
        (station) =>
          effectiveGrant(auth.assignments, 'reports.station.view', station.id)?.qualifier !==
          'stock_only',
      );
      return { day, mine };
    });
    if (mine.length === 0) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        message: 'Your role does not include the cash reports of any station.',
      });
    }
    // Each station's closed shifts, read as Shift reports reads them (it checks the station again). Read before
    // the rest, so a shift that closes meanwhile is in its report and is left out of the open ones below.
    const days = new Map<string, ShiftDay>();
    for (const station of mine) {
      days.set(station.id, await this.reports.day(auth, station.id, day));
    }
    const reported = new Set(
      [...days.values()].flatMap((each) => each.shifts.map((s) => s.shiftId)),
    );
    const ids = mine.map((station) => station.id);
    const { synced, open, held, sales, name, product } = await this.db.withTenant(
      tenantContext(auth),
      async (tx) => {
        const synced = await tx
          .select({ stationId: devices.stationId, at: max(devices.lastSyncedAt) })
          .from(devices)
          .where(and(inArray(devices.stationId, ids), isNull(devices.revokedAt)))
          .groupBy(devices.stationId);
        const open = (
          await tx
            .select()
            .from(shifts)
            .where(
              and(
                inArray(shifts.stationId, ids),
                eq(shifts.tradingDay, day),
                eq(shifts.status, 'open'),
              ),
            )
        ).filter((shift) => !reported.has(shift.id));
        const held = await tx
          .select({
            shiftId: shiftNozzles.shiftId,
            nozzleId: shiftNozzles.nozzleId,
            productId: shiftNozzles.productId,
            pump: pumps.name,
          })
          .from(shiftNozzles)
          .innerJoin(shifts, eq(shifts.id, shiftNozzles.shiftId))
          .innerJoin(nozzles, eq(nozzles.id, shiftNozzles.nozzleId))
          .innerJoin(pumps, eq(pumps.id, nozzles.pumpId))
          .where(and(inArray(shifts.stationId, ids), eq(shifts.tradingDay, day)))
          .orderBy(asc(pumps.name));
        const openIds = open.filter((shift) => shift.mode !== 'totals').map((shift) => shift.id);
        // What open shifts that record each sale have rung up so far; a voided sale is no sale.
        const sales =
          openIds.length === 0
            ? []
            : await tx
                .select({
                  shiftId: fuelSales.shiftId,
                  productId: fuelSales.productId,
                  quantityMilli: fuelSales.quantityMilli,
                  amountKobo: fuelSales.amountKobo,
                  method: fuelSales.method,
                })
                .from(fuelSales)
                .leftJoin(fuelSaleVoids, eq(fuelSaleVoids.saleId, fuelSales.id))
                .where(and(inArray(fuelSales.shiftId, openIds), isNull(fuelSaleVoids.id)));
        const productIds = [...new Set(held.map((each) => each.productId))];
        const about =
          productIds.length === 0
            ? []
            : await tx
                .select({
                  id: products.id,
                  name: products.name,
                  presetKey: products.presetKey,
                  unit: products.unit,
                })
                .from(products)
                .where(inArray(products.id, productIds));
        return {
          synced,
          open,
          held,
          sales,
          name: await namesOf(
            tx,
            open.map((shift) => shift.attendantId),
          ),
          product: new Map(about.map((row) => [row.id, row])),
        };
      },
    );
    const pumpsOf = (shiftId: string) => [
      ...new Set(held.filter((each) => each.shiftId === shiftId).map((each) => each.pump)),
    ];
    const productOf = (shiftId: string, nozzleId: string) =>
      held.find((each) => each.shiftId === shiftId && each.nozzleId === nozzleId)!.productId;

    const listed: Listed[] = [];
    for (const station of mine) {
      for (const report of days.get(station.id)!.shifts) {
        listed.push(closedShift(report, station, pumpsOf(report.shiftId), productOf));
      }
      for (const shift of open.filter((each) => each.stationId === station.id)) {
        const mineSales = sales.filter((sale) => sale.shiftId === shift.id);
        const salesKobo =
          shift.mode === 'totals'
            ? null
            : mineSales.reduce((sum, sale) => sum + sale.amountKobo, 0n);
        const fuels = new Map<
          string,
          { productId: string; soldMilli: bigint; valueKobo: bigint }
        >();
        for (const sale of mineSales) {
          const line = fuels.get(sale.productId) ?? {
            productId: sale.productId,
            soldMilli: 0n,
            valueKobo: 0n,
          };
          line.soldMilli += sale.quantityMilli;
          line.valueKobo += sale.amountKobo;
          fuels.set(sale.productId, line);
        }
        listed.push({
          shift: {
            shiftId: shift.id,
            stationId: station.id,
            stationName: station.name,
            attendantName: name(shift.attendantId),
            pumps: pumpsOf(shift.id),
            openedAt: shift.openedAt.toISOString(),
            closedAt: null,
            mode: shift.mode as OverviewShift['mode'],
            status: 'open',
            salesKobo: salesKobo?.toString() ?? null,
            varianceKobo: null,
          },
          figures: {
            status: 'open',
            salesKobo,
            varianceKobo: null,
            ...nonCashFromSales(mineSales),
            fuels: [...fuels.values()],
          },
        });
      }
    }
    listed.sort(
      ({ shift: a }, { shift: b }) =>
        a.openedAt.localeCompare(b.openedAt) || a.shiftId.localeCompare(b.shiftId),
    );

    const totalsOf = (figures: ShiftFigures[]): OverviewTotals => wire(dayTotals(figures), product);
    const lastSync = new Map(synced.map((row) => [row.stationId, row.at]));
    return {
      tradingDay: day,
      stations: mine.map((station) => {
        const at = lastSync.get(station.id) ?? null;
        return {
          stationId: station.id,
          name: station.name,
          lastSyncedAt: at?.toISOString() ?? null,
          lateSync: isLateSync(at, now),
          totals: totalsOf(
            listed
              .filter((each) => each.shift.stationId === station.id)
              .map((each) => each.figures),
          ),
        };
      }),
      totals: totalsOf(listed.map((each) => each.figures)),
      shifts: listed.map((each) => each.shift),
    };
  }
}

/** A shift as the list shows it, with the figures its totals are added from. */
type Listed = { shift: OverviewShift; figures: ShiftFigures };

/** A shift that has closed (also one waiting or reopened), by its shift report's latest version. */
function closedShift(
  report: ShiftReport,
  station: { id: string; name: string },
  pumpNames: string[],
  productOf: (shiftId: string, nozzleId: string) => string,
): Listed {
  const count = report.declarations.at(-1) ?? null;
  const salesKobo = report.nozzles.reduce((sum, nozzle) => sum + BigInt(nozzle.valueKobo), 0n);
  const varianceKobo = count ? BigInt(count.varianceKobo) : null;
  return {
    shift: {
      shiftId: report.shiftId,
      stationId: station.id,
      stationName: station.name,
      attendantName: report.attendantName,
      pumps: pumpNames,
      openedAt: report.openedAt,
      closedAt: report.closedAt,
      mode: report.mode,
      status: report.status,
      salesKobo: salesKobo.toString(),
      varianceKobo: varianceKobo?.toString() ?? null,
    },
    figures: {
      status: report.status,
      salesKobo,
      varianceKobo,
      cardKobo: count ? BigInt(count.cardKobo) : 0n,
      transferKobo: count ? BigInt(count.transferKobo) : 0n,
      fuels: report.nozzles.map((nozzle) => ({
        productId: productOf(report.shiftId, nozzle.nozzleId),
        soldMilli: BigInt(nozzle.soldMilli),
        valueKobo: BigInt(nozzle.valueKobo),
      })),
    },
  };
}

function wire(
  totals: DayTotals,
  product: Map<string, { name: string; presetKey: string | null; unit: string }>,
): OverviewTotals {
  return {
    salesKobo: totals.salesKobo.toString(),
    fuels: totals.fuels.map((fuel) => {
      const about = product.get(fuel.productId)!;
      return {
        productId: fuel.productId,
        name: about.name,
        presetKey: about.presetKey,
        unit: about.unit,
        soldMilli: fuel.soldMilli.toString(),
        valueKobo: fuel.valueKobo.toString(),
      };
    }),
    cashDifferenceKobo: totals.cashDifferenceKobo.toString(),
    countedShifts: totals.countedShifts,
    waitingShifts: totals.waitingShifts,
    openShifts: totals.openShifts,
    reportAtClose: totals.reportAtClose,
    paid: {
      cashKobo: totals.paid.cashKobo.toString(),
      cardKobo: totals.paid.cardKobo.toString(),
      transferKobo: totals.paid.transferKobo.toString(),
    },
  };
}
