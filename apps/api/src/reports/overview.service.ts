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
  tenants,
  tradingDays,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  addAlerts,
  addDayFigures,
  changeInTenths,
  dayCashDifference,
  stationDayCards,
  daysEndingOn,
  effectiveGrant,
  fuelParts,
  expensesRecorded,
  fuelRecorded,
  isDayIncomplete,
  shopRecorded,
  meterReadingToMl,
  openAlerts,
  priceInForce,
  shiftFuel,
  shiftRungUp,
  shortThisWeek,
  stationsWithPermission,
  tradingDayBounds,
  tradingDayOf,
  weekBefore,
  wetStockTotal,
  type CardCheck,
  type DayFigures,
  type DayTotals,
  type FuelAmount,
  type TerminalTotal,
} from '@dip-ledger/domain';
import type {
  CardAmounts,
  MeterMismatch,
  OpenShiftFigures,
  Overview,
  OverviewShift,
  OverviewTillAlert,
  OverviewFigures,
  OverviewShiftDetail,
  OverviewTotals,
  OverviewTrend,
} from '@dip-ledger/contracts';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { ShiftReportsService } from '../forecourt/shifts/shift-reports.service.js';
import {
  dailyFigures,
  enteredSalesUntil,
  figureNames,
  readShifts,
  wetStockDays,
  type ReadShift,
} from './daily-figures.js';
import { namesOf, pricesAt } from '../forecourt/shifts/shift-records.js';
import { tenantContext } from '../staff/staff-access.js';

/** README section 7, Sales by day: 7 or 14 days; the page shows either. */
const SALES_DAYS = 14;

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
    const { day, today, dayEnd, mine } = await this.scope(auth, tradingDay, now);
    return this.db.withTenant(tenantContext(auth), (tx) =>
      readOverview(tx, { day, today, dayEnd, mine }, now),
    );
  }

  /**
   * RPT-01 (web redesign part B): Sales by day, Which station is short this week, and the same weekday last week, from the
   * daily figures, so each bar is the day's own total.
   */
  async trend(
    auth: TenantAuth,
    query: { tradingDay?: string; stationId?: string },
    now = new Date(),
  ): Promise<OverviewTrend> {
    const { day, today, mine } = await this.scope(auth, query.tradingDay, now);
    const chosen = query.stationId ? mine.filter(({ id }) => id === query.stationId) : mine;
    if (chosen.length === 0)
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'No such station.' });
    const tradingDays = daysEndingOn(day, SALES_DAYS);
    const week = new Set(tradingDays.slice(-7));
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const read = await dailyFigures(tx, {
        stationIds: mine.map(({ id }) => id),
        from: tradingDays[0]!,
        to: day,
      });
      const shown = new Set(chosen.map(({ id }) => id));
      const byDay = new Map<string, DayFigures[]>(tradingDays.map((each) => [each, []]));
      for (const each of read)
        if (shown.has(each.stationId)) byDay.get(each.tradingDay)!.push(each.figures);
      const figures = new Map([...byDay].map(([each, days]) => [each, addDayFigures(days)]));
      const { products: about } = await figureNames(tx, {
        productIds: [...figures.values()].flatMap(({ fuel }) =>
          fuel.fuels.map(({ productId }) => productId),
        ),
      });
      const before = weekBefore(day);
      let change: bigint | null;
      if (today) {
        const stationIds = [...shown];
        const sofar = await enteredSalesUntil(tx, { stationIds, tradingDay: day, until: now });
        const then = await enteredSalesUntil(tx, {
          stationIds,
          tradingDay: before,
          until: new Date(now.getTime() - 7 * 86_400_000),
        });
        change = sofar === null || then === null ? null : changeInTenths(sofar, then);
      } else
        change = changeInTenths(
          figures.get(day)!.fuel.salesKobo,
          figures.get(before)!.fuel.salesKobo,
        );
      const amount = (part: FuelAmount) => ({
        litresMilli: part.litresMilli.toString(),
        valueKobo: part.valueKobo.toString(),
      });
      const nameOf = new Map(mine.map(({ id, name }) => [id, name]));
      return {
        days: [...figures].map(([each, ofDay]) => {
          const { fuel, shop } = ofDay;
          const parts = fuelParts(
            fuel.fuels.map((line) => ({ ...about.get(line.productId)!, ...line })),
          );
          return {
            tradingDay: each,
            pms: amount(parts.pms),
            ago: amount(parts.ago),
            other: amount(parts.other),
            total: amount(parts.total),
            shopKobo: shop.netKobo.toString(),
            recorded: fuelRecorded(ofDay),
          };
        }),
        week: shortThisWeek(
          mine.map(({ id }) => ({
            stationId: id,
            days: read
              .filter((each) => each.stationId === id && week.has(each.tradingDay))
              .map((each) => each.figures),
          })),
        ).map((line) => ({
          stationId: line.stationId,
          name: nameOf.get(line.stationId)!,
          differenceKobo: line.differenceKobo?.toString() ?? null,
        })),
        lastWeek:
          change === null
            ? null
            : {
                tradingDay: before,
                changeTenths: change.toString(),
                upTo: today ? now.toISOString() : null,
              },
      };
    });
  }

  /** The trading day asked for, and the stations whose cash reports the caller may read; 403 without any. */
  private async scope(auth: TenantAuth, tradingDay: string | undefined, now: Date) {
    const where = stationsWithPermission(auth.assignments, 'reports.station.view');
    const found = await this.db.withTenant(tenantContext(auth), async (tx) => {
      const [tenant] = await tx.select({ dayStart: tradingDays }).from(tenants);
      const current = tradingDayOf(now, tenant!.dayStart);
      const day = tradingDay ?? current;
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
      const dayEnd = tradingDayBounds(day, tenant!.dayStart).to;
      return { day, today: day === current, dayEnd, mine };
    });
    if (found.mine.length === 0) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        message: 'Your role does not include the cash reports of any station.',
      });
    }
    return found;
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
        check: report
          ? {
              ...report.card,
              cardSalesKobo: BigInt(report.card.cardSalesKobo),
              differenceKobo:
                report.card.differenceKobo === null ? null : BigInt(report.card.differenceKobo),
            }
          : null,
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

/** A trading day, its end, and the stations to read it at. */
export interface DayScope {
  day: string;
  /** Whether the day runs now. */
  today: boolean;
  dayEnd: Date;
  mine: readonly { id: string; name: string }[];
}

/** RPT-01, NOT-04: a trading day across stations, from the daily figures: Home's, and the daily summary's. */
export async function readOverview(
  tx: TenantTx,
  { day, today, dayEnd, mine }: DayScope,
  now: Date,
): Promise<Overview> {
  const ids = mine.map((station) => station.id);
  const days = await dailyFigures(tx, { stationIds: ids, from: day, to: day });
  const tanks = await wetStockDays(tx, { stationIds: ids, from: day, to: day });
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
  const cards = new Map(days.map((each) => [each.stationId, stationDayCards(each)]));
  const shiftChecks = new Map(
    [...cards.values()].flatMap((each) =>
      each.closedShifts.map((shift, i) => [shift.shiftId, each.shifts[i]!] as const),
    ),
  );
  const totalsOf = (figures: DayTotals, openElsewhere: number): OverviewTotals =>
    // "Open now" counts the open shifts carried over too; they add to no other figure.
    wire({ ...figures, openShifts: figures.openShifts + openElsewhere }, names.products);
  const carriedOpen = (stationId?: string) =>
    carried.filter(
      (shift) =>
        shift.status === 'open' && (stationId === undefined || shift.stationId === stationId),
    ).length;
  const lastSync = new Map(synced.map((row) => [row.stationId, row.at]));
  const listed = mine.map((station) => {
    const at = lastSync.get(station.id) ?? null;
    const { figures } = of.get(station.id)!;
    const { day: check, shifts: ofShifts, tills: ofTills } = cards.get(station.id)!;
    const lateSync = isDayIncomplete(at, dayEnd, now);
    const tankDays = tanks.get(station.id)!.map((tank) => ({ ...tank.days[0]!, unit: tank.unit }));
    const alerts = openAlerts({
      figures,
      cardAlerts: [check, ...ofShifts, ...ofTills].filter(({ alert }) => alert).length,
      tanksBeyondLimit: tankDays.filter(
        (tank) => tank.final && (tank.status === 'gain' || tank.status === 'loss'),
      ).length,
      lateSync,
    });
    return {
      tankDays,
      alerts,
      wire: {
        stationId: station.id,
        name: station.name,
        lastSyncedAt: at?.toISOString() ?? null,
        lateSync,
        ...cardAlert(check.terminals, check),
        totals: totalsOf(figures.fuel, carriedOpen(station.id)),
        figures: figuresOf(figures, tankDays, alerts),
      },
    };
  });
  const company = addDayFigures(days.map((each) => each.figures));
  return {
    tradingDay: day,
    today,
    stations: listed.map((station) => station.wire),
    totals: totalsOf(company.fuel, carriedOpen()),
    figures: figuresOf(
      company,
      listed.flatMap((station) => station.tankDays),
      addAlerts(listed.map((station) => station.alerts)),
    ),
    shifts: [...inDay, ...carried]
      .map((shift) =>
        listedShift(shift, {
          stationName: stationName.get(shift.stationId)!,
          attendantName: name(shift.attendantId),
          // A card alert of an earlier day is that day's: Home shows today's only.
          check: shift.tradingDay === day ? (shiftChecks.get(shift.shiftId) ?? null) : null,
        }),
      )
      .sort((a, b) => a.openedAt.localeCompare(b.openedAt) || a.shiftId.localeCompare(b.shiftId)),
    tillAlerts: [...cards].flatMap(([stationId, { countedTills, tills }]) =>
      countedTills.flatMap((till, i): OverviewTillAlert[] => {
        const alert = cardAlert(till.terminals, tills[i]!);
        if (alert.cardAlertKobo === null) return [];
        return [
          {
            tillId: till.tillId,
            stationId,
            stationName: stationName.get(stationId)!,
            cashierName: till.cashierName,
            tradingDay: till.tradingDay,
            openedAt: till.openedAt.toISOString(),
            ...alert,
          },
        ];
      }),
    ),
  };
}

/** RPT-01: the rest of a day, of a station or the company. */
function figuresOf(
  figures: DayFigures,
  tanks: readonly { unit: string; varianceMilli: string | null }[],
  alerts: OverviewFigures['alerts'],
): OverviewFigures {
  const wet = wetStockTotal(
    tanks.map(({ unit, varianceMilli }) => ({
      unit,
      varianceMilli: varianceMilli === null ? null : BigInt(varianceMilli),
    })),
  );
  return {
    fuelRecorded: fuelRecorded(figures),
    shopKobo: shopRecorded(figures) ? figures.shop.netKobo.toString() : null,
    cashDifferenceKobo: dayCashDifference(figures)?.toString() ?? null,
    countedTills: figures.shop.countedTills,
    waitingTills: figures.shop.waitingTills,
    cardDifferenceKobo: figures.card.differenceKobo?.toString() ?? null,
    wetStock: {
      varianceMilli: wet.varianceMilli?.toString() ?? null,
      missing: wet.missing,
      otherUnits: wet.otherUnits.map(({ unit, varianceMilli }) => ({
        unit,
        varianceMilli: varianceMilli.toString(),
      })),
    },
    expenses: {
      approvedKobo: expensesRecorded(figures) ? figures.expenses.approved.kobo.toString() : null,
      pendingKobo: figures.expenses.pending.kobo.toString(),
    },
    toLodgeKobo: figures.lodge.counted > 0 ? figures.lodge.toLodgeKobo.toString() : null,
    alerts,
  };
}

/** A shift as Home and Shifts list it: by its latest closing and count, or what it has rung up so far. */
function listedShift(
  shift: ReadShift,
  about: {
    stationName: string;
    attendantName: string | null;
    /** Its card check in its day's; null while it is open. */
    check: CardCheck | null;
  },
): OverviewShift {
  const figures = shiftFuel(shift);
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
    // Without totals of its own, or on a terminal it shared with the shop, its card sales are checked in the day's.
    ...(about.check
      ? cardAlert(shift.terminals, about.check)
      : { cardAlertKobo: null, cardAmounts: null }),
  };
}

/** BR-SHF-09: a card difference that is an alert, with both sides of its check; otherwise neither. */
function cardAlert(
  terminals: readonly TerminalTotal[],
  check: CardCheck,
):
  { cardAlertKobo: string; cardAmounts: CardAmounts } | { cardAlertKobo: null; cardAmounts: null } {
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
