import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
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
  ne,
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
  meterReadingToMl,
  priceInForce,
  rungUp,
  stationsWithPermission,
  type DayTotals,
  type ShiftFigures,
} from '@dip-ledger/domain';
import type {
  CardAmounts,
  CardCheckItem,
  MeterMismatch,
  OpenShiftFigures,
  Overview,
  OverviewShift,
  OverviewShiftDetail,
  OverviewTotals,
  ShiftDay,
  ShiftReport,
} from '@dip-ledger/contracts';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { ShiftReportsService } from '../forecourt/shifts/shift-reports.service.js';
import { namesOf, pricesAt, tradingDayAt } from '../forecourt/shifts/shift-records.js';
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
    const { day, today, mine, back } = await this.db.withTenant(tenantContext(auth), async (tx) => {
      const current = await tradingDayAt(tx, now);
      const day = tradingDay ?? current;
      const today = day === current;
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
      // Today also lists the shifts reopened on an earlier day and waiting for their correction.
      const back =
        today && mine.length > 0
          ? await tx
              .select({ id: shifts.id, stationId: shifts.stationId, tradingDay: shifts.tradingDay })
              .from(shifts)
              .where(
                and(
                  inArray(
                    shifts.stationId,
                    mine.map((station) => station.id),
                  ),
                  eq(shifts.status, 'reopened'),
                  ne(shifts.tradingDay, day),
                ),
              )
          : [];
      return { day, today, mine, back };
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
    // A reopened shift of an earlier day, by its own day's report.
    const earlier = new Map<string, ShiftDay>();
    const reopened: { report: ShiftReport; stationId: string; tradingDay: string }[] = [];
    for (const shift of back) {
      const key = `${shift.stationId} ${shift.tradingDay}`;
      if (!earlier.has(key)) {
        earlier.set(key, await this.reports.day(auth, shift.stationId, shift.tradingDay));
      }
      const report = earlier.get(key)!.shifts.find((each) => each.shiftId === shift.id);
      if (report)
        reopened.push({ report, stationId: shift.stationId, tradingDay: shift.tradingDay });
    }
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
                // Today: every shift open now, whatever its trading day.
                today ? undefined : eq(shifts.tradingDay, day),
                eq(shifts.status, 'open'),
              ),
            )
        ).filter((shift) => !reported.has(shift.id));
        const listedIds = [
          ...reported,
          ...reopened.map((each) => each.report.shiftId),
          ...open.map((shift) => shift.id),
        ];
        const held =
          listedIds.length === 0
            ? []
            : await tx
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
                .where(inArray(shiftNozzles.shiftId, listedIds))
                .orderBy(asc(pumps.name));
        const openIds = open.filter((shift) => shift.mode !== 'totals').map((shift) => shift.id);
        // What open shifts that record each sale have rung up so far; a voided sale is no sale.
        const sales =
          openIds.length === 0
            ? []
            : await tx
                .select({
                  shiftId: fuelSales.shiftId,
                  nozzleId: fuelSales.nozzleId,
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
        listed.push(closedShift(report, day, station, pumpsOf(report.shiftId), productOf));
      }
      for (const { report, stationId, tradingDay } of reopened) {
        if (stationId !== station.id) continue;
        const each = closedShift(report, tradingDay, station, pumpsOf(report.shiftId), productOf);
        // Its sales stay in its own day; a card alert there is that day's (Home shows today's only).
        listed.push({
          shift: { ...each.shift, cardAlertKobo: null, cardAmounts: null },
          figures: { ...each.figures, carried: true },
        });
      }
      for (const shift of open.filter((each) => each.stationId === station.id)) {
        const so =
          shift.mode === 'totals'
            ? null
            : rungUp(sales.filter((sale) => sale.shiftId === shift.id));
        listed.push({
          shift: {
            shiftId: shift.id,
            tradingDay: shift.tradingDay,
            stationId: station.id,
            stationName: station.name,
            attendantName: name(shift.attendantId),
            pumps: pumpsOf(shift.id),
            openedAt: shift.openedAt.toISOString(),
            closedAt: null,
            mode: shift.mode as OverviewShift['mode'],
            status: 'open',
            salesKobo: so?.salesKobo.toString() ?? null,
            varianceKobo: null,
            cardAlertKobo: null,
            cardAmounts: null,
          },
          figures: {
            carried: shift.tradingDay !== day,
            status: 'open',
            salesKobo: so?.salesKobo ?? null,
            varianceKobo: null,
            cardKobo: so?.cardKobo ?? 0n,
            transferKobo: so?.transferKobo ?? 0n,
            fuels: so?.byProduct ?? [],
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
          cardAlertKobo: alertOf(days.get(station.id)!.card),
          cardAmounts: amountsOf(days.get(station.id)!.card),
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
  /**
   * RPT-01, the shift panel (README section 7): one shift, of a station whose cash reports the caller may read.
   * Any other shift is "No such shift", so a caller can't learn that it exists (RPT-14).
   */
  async shift(auth: TenantAuth, shiftId: string, now = new Date()): Promise<OverviewShiftDetail> {
    const found = await this.db.withTenant(tenantContext(auth), async (tx) => {
      const [row] = await tx
        .select({ shift: shifts, stationName: stations.name })
        .from(shifts)
        .innerJoin(stations, eq(stations.id, shifts.stationId))
        .where(eq(shifts.id, shiftId));
      return row ?? null;
    });
    const grant =
      found && effectiveGrant(auth.assignments, 'reports.station.view', found.shift.stationId);
    if (!found || !grant || grant.qualifier === 'stock_only') {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'No such shift.' });
    }
    const { shift, stationName } = found;
    const station = { id: shift.stationId, name: stationName };
    const report =
      shift.status === 'open'
        ? null
        : ((await this.reports.day(auth, shift.stationId, shift.tradingDay)).shifts.find(
            (each) => each.shiftId === shift.id,
          ) ?? null);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const held = await tx
        .select({
          nozzleId: shiftNozzles.nozzleId,
          productId: shiftNozzles.productId,
          pump: pumps.name,
          nozzle: nozzles.name,
          productName: products.name,
          unit: products.unit,
          openingMeter: shiftNozzles.openingMeter,
          previousMeter: shiftNozzles.previousMeter,
          mismatchReason: shiftNozzles.mismatchReason,
          mismatchNote: shiftNozzles.mismatchNote,
        })
        .from(shiftNozzles)
        .innerJoin(nozzles, eq(nozzles.id, shiftNozzles.nozzleId))
        .innerJoin(pumps, eq(pumps.id, nozzles.pumpId))
        .innerJoin(products, eq(products.id, shiftNozzles.productId))
        .where(eq(shiftNozzles.shiftId, shift.id))
        .orderBy(asc(pumps.name), asc(nozzles.name));
      const label = (each: (typeof held)[number]) => `${each.pump} ${each.nozzle}`;
      const pumpNames = [...new Set(held.map((each) => each.pump))];
      const mismatches: MeterMismatch[] = held
        .filter(
          (each) => meterReadingToMl(each.openingMeter) !== meterReadingToMl(each.previousMeter),
        )
        .map((each) => ({
          nozzleId: each.nozzleId,
          label: label(each),
          previousMeter: each.previousMeter,
          openingMeter: each.openingMeter,
          reason: each.mismatchReason as MeterMismatch['reason'],
          note: each.mismatchNote,
        }));
      if (report) {
        const productOf = (_: string, nozzleId: string) =>
          held.find((each) => each.nozzleId === nozzleId)!.productId;
        const listed = closedShift(report, shift.tradingDay, station, pumpNames, productOf);
        return {
          shift: listed.shift,
          report,
          open: null,
          mismatches,
        };
      }
      // Still open (or closed between the two reads, which a reload shows): what it has rung up so far.
      const totals = shift.mode === 'totals';
      const sales = totals
        ? []
        : await tx
            .select({
              nozzleId: fuelSales.nozzleId,
              productId: fuelSales.productId,
              quantityMilli: fuelSales.quantityMilli,
              amountKobo: fuelSales.amountKobo,
              method: fuelSales.method,
            })
            .from(fuelSales)
            .leftJoin(fuelSaleVoids, eq(fuelSaleVoids.saleId, fuelSales.id))
            .where(and(eq(fuelSales.shiftId, shift.id), isNull(fuelSaleVoids.id)));
      const so = totals ? null : rungUp(sales);
      const productIds = [...new Set(held.map((each) => each.productId))];
      const prices = productIds.length === 0 ? [] : await pricesAt(tx, productIds, shift.stationId);
      const name = await namesOf(tx, [shift.attendantId]);
      const text = (kobo: bigint | undefined) => (kobo === undefined ? null : kobo.toString());
      const open: OpenShiftFigures = {
        nozzles: held.map((each) => {
          const line = so?.byNozzle.find((sold) => sold.nozzleId === each.nozzleId);
          return {
            nozzleId: each.nozzleId,
            label: label(each),
            productName: each.productName,
            unit: each.unit,
            openingMeter: each.openingMeter,
            soldMilli: so ? (line?.soldMilli ?? 0n).toString() : null,
            valueKobo: so ? (line?.valueKobo ?? 0n).toString() : null,
            priceKobo: text(priceInForce(prices, each.productId, shift.stationId, now)?.priceKobo),
          };
        }),
        salesKobo: text(so?.salesKobo),
        cardKobo: text(so?.cardKobo),
        transferKobo: text(so?.transferKobo),
        cashExpectedKobo: text(so?.cashExpectedKobo),
      };
      return {
        shift: {
          shiftId: shift.id,
          tradingDay: shift.tradingDay,
          stationId: station.id,
          stationName: station.name,
          attendantName: name(shift.attendantId),
          pumps: pumpNames,
          openedAt: shift.openedAt.toISOString(),
          closedAt: null,
          mode: shift.mode as OverviewShift['mode'],
          status: 'open',
          salesKobo: text(so?.salesKobo),
          varianceKobo: null,
          cardAlertKobo: null,
          cardAmounts: null,
        },
        report: null,
        open,
        mismatches,
      };
    });
  }
}

/** A shift as the list shows it, with the figures its totals are added from. */
type Listed = { shift: OverviewShift; figures: ShiftFigures };

/** A shift that has closed (also one waiting or reopened), by its shift report's latest version. */
function closedShift(
  report: ShiftReport,
  tradingDay: string,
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
      tradingDay,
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
      cardAlertKobo: alertOf(report.card),
      cardAmounts: amountsOf(report.card),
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

/** BR-SHF-09: a card difference that is an alert, or null. */
function alertOf(card: CardCheckItem): string | null {
  return card.alert ? card.differenceKobo : null;
}

/** BR-SHF-09: with an alert, the terminal totals and the card sales of the same check. */
function amountsOf(card: CardCheckItem): CardAmounts | null {
  if (!card.alert) return null;
  const terminalKobo = card.terminals.reduce((sum, each) => sum + BigInt(each.totalKobo), 0n);
  return { terminalKobo: terminalKobo.toString(), recordedKobo: card.cardSalesKobo };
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
