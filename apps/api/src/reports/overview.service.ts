import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  devices,
  eq,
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
  addDayFigures,
  cardCheck,
  dayCardFigures,
  effectiveGrant,
  isLateSync,
  meterReadingToMl,
  priceInForce,
  shiftCardKobo,
  shiftFuel,
  shiftRungUp,
  stationsWithPermission,
  type CardCheck,
  type DayTotals,
  type TerminalTotal,
} from '@dip-ledger/domain';
import type {
  CardAmounts,
  MeterMismatch,
  OpenShiftFigures,
  Overview,
  OverviewShift,
  OverviewShiftDetail,
  OverviewTotals,
} from '@dip-ledger/contracts';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { ShiftReportsService } from '../forecourt/shifts/shift-reports.service.js';
import { dailyFigures, figureNames, readShifts, type ReadShift } from './daily-figures.js';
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
    const { day, today, mine } = await this.db.withTenant(tenantContext(auth), async (tx) => {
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
      return { day, today, mine };
    });
    if (mine.length === 0) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        message: 'Your role does not include the cash reports of any station.',
      });
    }
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const ids = mine.map((station) => station.id);
      const days = await dailyFigures(tx, { stationIds: ids, from: day, to: day });
      const inDay = days.flatMap((each) => each.shifts);
      // Today also lists every shift still open from an earlier day, and those reopened there and waiting for their
      // correction. Their sales stay in their own day.
      const carried = today
        ? await readShifts(
            tx,
            and(
              inArray(shifts.stationId, ids),
              inArray(shifts.status, ['open', 'reopened']),
              ne(shifts.tradingDay, day),
            )!,
          )
        : [];
      const synced = await tx
        .select({ stationId: devices.stationId, at: max(devices.lastSyncedAt) })
        .from(devices)
        .where(and(inArray(devices.stationId, ids), isNull(devices.revokedAt)))
        .groupBy(devices.stationId);
      const name = await namesOf(
        tx,
        [...inDay, ...carried].map((shift) => shift.attendantId),
      );
      const names = await figureNames(tx, {
        productIds: inDay.flatMap((shift) => shift.nozzles.map((nozzle) => nozzle.productId)),
      });
      const stationName = new Map(mine.map((station) => [station.id, station.name]));
      const of = new Map(days.map((each) => [each.stationId, each]));
      const totalsOf = (figures: DayTotals, openElsewhere: number): OverviewTotals =>
        // "Open now" counts the open shifts carried over too; they add to no other figure.
        wire({ ...figures, openShifts: figures.openShifts + openElsewhere }, names.products);
      const carriedOpen = (stationId?: string) =>
        carried.filter(
          (shift) =>
            shift.status === 'open' && (stationId === undefined || shift.stationId === stationId),
        ).length;
      const lastSync = new Map(synced.map((row) => [row.stationId, row.at]));
      return {
        tradingDay: day,
        stations: mine.map((station) => {
          const at = lastSync.get(station.id) ?? null;
          const { figures, dayTerminals, shifts: own } = of.get(station.id)!;
          const check = dayCardFigures(
            dayTerminals,
            own.filter((shift) => shift.status !== 'open').map(cardsOf),
          ).day;
          return {
            stationId: station.id,
            name: station.name,
            lastSyncedAt: at?.toISOString() ?? null,
            lateSync: isLateSync(at, now),
            ...cardAlert(dayTerminals, check),
            totals: totalsOf(figures.fuel, carriedOpen(station.id)),
          };
        }),
        totals: totalsOf(addDayFigures(days.map((each) => each.figures)).fuel, carriedOpen()),
        shifts: [...inDay, ...carried]
          .map((shift) =>
            listedShift(shift, {
              stationName: stationName.get(shift.stationId)!,
              attendantName: name(shift.attendantId),
              // A card alert of an earlier day is that day's: Home shows today's only.
              carried: shift.tradingDay !== day,
            }),
          )
          .sort(
            (a, b) => a.openedAt.localeCompare(b.openedAt) || a.shiftId.localeCompare(b.shiftId),
          ),
      };
    });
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
      const [read] = await readShifts(tx, eq(shifts.id, shift.id));
      const name = await namesOf(tx, [shift.attendantId]);
      // Still open, or closed between the two reads, which a reload shows: what it has rung up so far.
      const standing = report ? read! : { ...read!, status: 'open' as const, closedAt: null };
      const listed = listedShift(standing, {
        stationName,
        attendantName: name(shift.attendantId),
        carried: false,
      });
      if (report) return { shift: listed, report, open: null, mismatches };
      const so = shiftRungUp(standing);
      const productIds = [...new Set(held.map((each) => each.productId))];
      const prices = productIds.length === 0 ? [] : await pricesAt(tx, productIds, shift.stationId);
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
      return { shift: listed, report: null, open, mismatches };
    });
  }
}

const cardsOf = (shift: ReadShift) => ({
  cardKobo: shiftCardKobo(shift),
  terminals: shift.terminals,
});

/** A shift as Home and Shifts list it: by its latest closing and count, or what it has rung up so far. */
function listedShift(
  shift: ReadShift,
  about: {
    stationName: string;
    attendantName: string | null;
    carried: boolean;
  },
): OverviewShift {
  const figures = shiftFuel(shift);
  const cards = cardsOf(shift);
  return {
    shiftId: shift.shiftId,
    tradingDay: shift.tradingDay,
    stationId: shift.stationId,
    stationName: about.stationName,
    attendantName: about.attendantName,
    pumps: [...new Set(shift.nozzles.map((nozzle) => nozzle.pump))],
    openedAt: shift.openedAt.toISOString(),
    closedAt: shift.closedAt?.toISOString() ?? null,
    mode: shift.mode as OverviewShift['mode'],
    status: shift.status,
    salesKobo: figures.salesKobo?.toString() ?? null,
    varianceKobo: figures.varianceKobo?.toString() ?? null,
    ...(shift.status === 'open' || about.carried
      ? { cardAlertKobo: null, cardAmounts: null }
      : // Without totals of its own, its card sales are checked in the day's.
        cardAlert(shift.terminals, cardCheck(shift.terminals, cards.cardKobo))),
  };
}

/** BR-SHF-09: a card difference that is an alert, with both sides of its check; otherwise neither. */
function cardAlert(
  terminals: readonly TerminalTotal[],
  check: CardCheck,
): { cardAlertKobo: string | null; cardAmounts: CardAmounts | null } {
  if (!check.alert || check.differenceKobo === null)
    return { cardAlertKobo: null, cardAmounts: null };
  const terminalKobo = terminals.reduce((sum, each) => sum + each.totalKobo, 0n);
  return {
    cardAlertKobo: check.differenceKobo.toString(),
    cardAmounts: {
      terminalKobo: terminalKobo.toString(),
      recordedKobo: check.cardSalesKobo.toString(),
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
