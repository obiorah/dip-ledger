import { Injectable } from '@nestjs/common';
import {
  and,
  asc,
  deliveries,
  deliveryClaims,
  desc,
  devices,
  dips,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  products,
  shifts,
  stations,
  tankLedger,
  tanks,
  tenants,
  tradingDays,
  type TenantTx,
} from '@dip-ledger/db';
import {
  bookStockMilli,
  dayBefore,
  DEVICE_SILENT_MS,
  dueDipReminders,
  isBelowLowLevel,
  isDeviceSilent,
  isNegativeStock,
  nextDipReminder,
  SHIFT_ALERTS_TO,
  daysEndingOn,
  dayStartForPhones,
  DEFAULT_TRADING_DAY_START,
  tradingDayOf,
  type NotificationParams,
  type NotificationType,
  type DayStart,
} from '@dip-ledger/domain';
import { reconcile } from '../forecourt/wet-stock/reconciliation.service.js';
import { asCounted } from '../forecourt/wet-stock/tank-ledger-moves.js';
import { NotificationsService } from './notifications.service.js';

/** WET-04: claims opened this long ago or less are told about; an older one was told about already. */
const CLAIMS_WITHIN_MS = 7 * 24 * 60 * 60_000;
/** WET-07: the days whose reconciliation is looked at: today and the two before it. */
const VARIANCE_DAYS = 3;

const unitOf = (unit: string) => (unit === 'litre' ? 'L' : unit);

interface Raise {
  stationId: string;
  type: NotificationType;
  entityType: string;
  entityId: string;
  dedupeKey: string;
  params: Omit<NotificationParams, 'station'>;
  to: string[];
}

/**
 * NOT-03, NOT-06 (P1.4): what the tanks and devices of a business raise, worked out by a background job from
 * what is recorded, so nothing is missed when records sync late or out of order. Each event tells nobody
 * twice (its dedupe key), so the job may run again at any time.
 */
@Injectable()
export class TankAlertsService {
  constructor(private readonly notifications: NotificationsService) {}

  /** Raises what is due at `now`; returns when the next thing falls due (a reminder, a device going silent). */
  async check(tx: TenantTx, tenantId: string, now: Date): Promise<Date> {
    const [tenant] = await tx.select({ dayStart: tradingDays }).from(tenants);
    // A job for a business that is no longer there: nothing to look at.
    if (!tenant) return nextDipReminder(now, DEFAULT_TRADING_DAY_START);
    const dayStart = tenant.dayStart;
    const stationRows = await tx
      .select({ id: stations.id })
      .from(stations)
      .where(isNull(stations.archivedAt))
      .orderBy(asc(stations.id));
    const tankRows = await tx
      .select({
        id: tanks.id,
        stationId: tanks.stationId,
        name: tanks.name,
        capacityMilli: tanks.capacityMilli,
        lowLevelMilli: tanks.lowLevelMilli,
        lowLevelPercent: tanks.lowLevelPercent,
        unit: products.unit,
      })
      .from(tanks)
      .innerJoin(products, eq(products.id, tanks.productId))
      .where(isNull(tanks.archivedAt))
      .orderBy(asc(tanks.name), asc(tanks.id));
    const live = new Set(stationRows.map(({ id }) => id));
    const active = tankRows.filter((tank) => live.has(tank.stationId));

    const raised: Raise[] = [
      ...(await this.stock(tx, active)),
      ...(await this.variances(tx, stationRows, now, dayStart)),
      ...(await this.claims(tx, now)),
      ...(await this.dipsMissing(tx, active, now, dayStart)),
    ];
    const silent = await this.silentDevices(tx, now);
    raised.push(...silent.raised);
    for (const event of raised) await this.notifications.raise(tx, { tenantId, ...event });

    const next = nextDipReminder(now, dayStart);
    const phones = await this.phoneDayStart(tx, tenantId, now);
    return [next, silent.next, phones].reduce<Date>(
      (soonest, at) => (at && at < soonest ? at : soonest),
      next,
    );
  }

  /** PLT-14: gives the phones a new day start when it begins (ADR 0015); returns when the next one does. */
  private async phoneDayStart(tx: TenantTx, tenantId: string, now: Date): Promise<Date | null> {
    const [tenant] = await tx
      .select({ dayStart: tradingDays, given: tenants.tradingDayStart })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    const { start, changesAt } = dayStartForPhones(tenant!.dayStart, now);
    if (tenant!.given.slice(0, 5) === start) return changesAt;
    // Again under a lock: the owner may be choosing another start at this moment.
    const [held] = await tx
      .select({ dayStart: tradingDays })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .for('no key update');
    const due = dayStartForPhones(held!.dayStart, now);
    await tx.update(tenants).set({ tradingDayStart: due.start }).where(eq(tenants.id, tenantId));
    return due.changesAt;
  }

  /**
   * WET-10, BR-WET-07: a tank below its low level, or below zero, by its book stock (bookStockMilli, the
   * reconciliation's basis). Once for each dip the book stock starts from: a new dip that is still low tells
   * again, a sale after it does not. Each tank's latest dip, of any purpose, is also looked at by its own
   * litres, once for that dip.
   */
  private async stock(tx: TenantTx, active: TankRow[]): Promise<Raise[]> {
    if (active.length === 0) return [];
    const tankIds = active.map(({ id }) => id);
    const latest = await tx
      .selectDistinctOn([dips.tankId], {
        id: dips.id,
        tankId: dips.tankId,
        volumeMilli: dips.volumeMilli,
      })
      .from(dips)
      .where(inArray(dips.tankId, tankIds))
      .orderBy(dips.tankId, desc(dips.dippedAt), desc(dips.receivedAt), desc(dips.id));
    // The latest trading day of each tank with an opening or closing dip, and the dips of it and the day before.
    const lastDays = await tx
      .selectDistinctOn([dips.tankId], { tankId: dips.tankId, tradingDay: dips.tradingDay })
      .from(dips)
      .where(and(inArray(dips.tankId, tankIds), inArray(dips.purpose, ['opening', 'closing'])))
      .orderBy(dips.tankId, desc(dips.tradingDay));
    const since = lastDays.reduce<string | null>(
      (earliest, { tradingDay }) =>
        earliest === null || tradingDay < earliest ? tradingDay : earliest,
      null,
    );
    const dayDips =
      since === null
        ? []
        : (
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
                  inArray(dips.tankId, tankIds),
                  inArray(dips.purpose, ['opening', 'closing']),
                  gte(dips.tradingDay, dayBefore(since)),
                ),
              )
          ).map((dip) => ({ ...dip, dippedAt: dip.dippedAt.toISOString() }));
    const moves =
      since === null
        ? []
        : await asCounted(
            tx,
            await tx
              .select({
                tankId: tankLedger.tankId,
                quantityMilli: tankLedger.quantityMilli,
                occurredAt: tankLedger.occurredAt,
                tradingDay: tankLedger.tradingDay,
                reversesId: tankLedger.reversesId,
              })
              .from(tankLedger)
              .where(and(inArray(tankLedger.tankId, tankIds), gte(tankLedger.tradingDay, since))),
          );
    const alerts = await this.notifications.holdersByStation(tx, SHIFT_ALERTS_TO);
    const raise = (tank: TankRow, dipId: string, stock: bigint): Raise[] => {
      const type = isNegativeStock(stock)
        ? 'tank_negative_stock'
        : isBelowLowLevel(stock, tank)
          ? 'tank_low_level'
          : null;
      if (!type) return [];
      return [
        {
          stationId: tank.stationId,
          type,
          entityType: 'tank',
          entityId: tank.id,
          dedupeKey: `${type}:${tank.id}:${dipId}`,
          params: { tank: tank.name, stockMilli: stock.toString(), unit: unitOf(tank.unit) },
          to: alerts(tank.stationId),
        },
      ];
    };
    return active.flatMap((tank) => {
      const book = bookStockMilli(
        dayDips,
        tank.id,
        moves.filter(({ tankId }) => tankId === tank.id),
      );
      const fromBook = book ? raise(tank, book.dip.id, book.milli) : [];
      const dip = latest.find(({ tankId }) => tankId === tank.id);
      // The dip's own litres, once for that dip, unless the book stock starts from it (and so says more)
      // or tells already.
      const fromDip =
        dip && dip.id !== book?.dip.id && fromBook.length === 0
          ? raise(tank, dip.id, dip.volumeMilli)
          : [];
      return [...fromBook, ...fromDip];
    });
  }

  /** WET-07, WET-09, NOT-03: a final day beyond its tolerance, once per tank and day. */
  private async variances(
    tx: TenantTx,
    stationRows: { id: string }[],
    now: Date,
    dayStart: DayStart,
  ): Promise<Raise[]> {
    const days = daysEndingOn(tradingDayOf(now, dayStart), VARIANCE_DAYS);
    const alerts = await this.notifications.holdersByStation(tx, SHIFT_ALERTS_TO);
    const raised: Raise[] = [];
    for (const station of stationRows)
      for (const { days: tankDays, ...tank } of await reconcile(tx, station.id, days))
        for (const [index, day] of tankDays.entries()) {
          const tradingDay = days[index]!;
          if (!day.final || (day.status !== 'gain' && day.status !== 'loss')) continue;
          raised.push({
            stationId: station.id,
            type: 'wetstock_variance',
            entityType: 'tank',
            entityId: tank.tankId,
            dedupeKey: `wetstock_variance:${tank.tankId}:${tradingDay}`,
            params: {
              tank: tank.tankName,
              tradingDay,
              ...(day.varianceMilli === null ? {} : { varianceMilli: day.varianceMilli }),
              ...(day.varianceBp === null ? {} : { varianceBp: day.varianceBp }),
              toleranceBp: String(tank.toleranceBp),
              unit: unitOf(tank.unit),
            },
            to: alerts(station.id),
          });
        }
    return raised;
  }

  /**
   * WET-04, NOT-03: a short delivery's claim, to those who decide claims and the station's managers.
   * TODO(PRD-GAP): NOT-03 names the type, not who hears of it. Default: the managers and owners, and the
   * holders of `supplier.manage` who settle or write it off.
   */
  private async claims(tx: TenantTx, now: Date): Promise<Raise[]> {
    const opened = await tx
      .select({
        id: deliveryClaims.id,
        stationId: deliveryClaims.stationId,
        deliveryId: deliveryClaims.deliveryId,
        shortMilli: deliveryClaims.shortMilli,
        waybill: deliveries.waybillNo,
        unit: products.unit,
      })
      .from(deliveryClaims)
      .innerJoin(deliveries, eq(deliveries.id, deliveryClaims.deliveryId))
      .innerJoin(products, eq(products.id, deliveries.productId))
      .where(gt(deliveryClaims.openedAt, new Date(now.getTime() - CLAIMS_WITHIN_MS)));
    if (opened.length === 0) return [];
    const alerts = await this.notifications.holdersByStation(tx, SHIFT_ALERTS_TO);
    const deciders = await this.notifications.holdersByStation(tx, 'supplier.manage');
    return opened.map((claim) => ({
      stationId: claim.stationId,
      type: 'delivery_short' as const,
      entityType: 'delivery',
      entityId: claim.deliveryId,
      dedupeKey: `delivery_short:${claim.id}`,
      params: {
        shortMilli: claim.shortMilli.toString(),
        waybill: claim.waybill,
        unit: unitOf(claim.unit),
      },
      to: [...new Set([...alerts(claim.stationId), ...deciders(claim.stationId)])],
    }));
  }

  /**
   * WET-02: the day's opening or closing dip missing on any active tank, once per station, day and dip.
   * TODO(PRD-GAP): WET-02 does not say who is reminded. Default: the station's managers and storekeepers,
   * who record dips there, or the owners when the station has neither.
   */
  private async dipsMissing(
    tx: TenantTx,
    active: TankRow[],
    now: Date,
    dayStart: DayStart,
  ): Promise<Raise[]> {
    const due = dueDipReminders(now, dayStart);
    if (due.length === 0 || active.length === 0) return [];
    const tradingDay = due[0]!.tradingDay;
    const taken = await tx
      .selectDistinct({ tankId: dips.tankId, purpose: dips.purpose })
      .from(dips)
      .where(and(eq(dips.tradingDay, tradingDay), inArray(dips.purpose, ['opening', 'closing'])));
    const raised: Raise[] = [];
    for (const stationId of [...new Set(active.map((tank) => tank.stationId))])
      for (const { dip } of due) {
        const missing = active.filter(
          (tank) =>
            tank.stationId === stationId &&
            !taken.some((one) => one.tankId === tank.id && one.purpose === dip),
        );
        if (missing.length === 0) continue;
        raised.push({
          stationId,
          type: 'dip_missing',
          entityType: 'station',
          entityId: stationId,
          dedupeKey: `dip_missing:${stationId}:${tradingDay}:${dip}`,
          params: { dip, tradingDay, tanks: missing.map((tank) => tank.name).join(', ') },
          to: await this.dippers(tx, stationId),
        });
      }
    return raised;
  }

  /**
   * NOT-03: a device not synced for more than 6 hours while its station trades, once for each silence.
   * TODO(PRD-GAP): "during trading" is not defined. Default: while the device's station has a shift open.
   */
  private async silentDevices(
    tx: TenantTx,
    now: Date,
  ): Promise<{ raised: Raise[]; next: Date | null }> {
    const rows = await tx
      .select({
        id: devices.id,
        name: devices.name,
        stationId: devices.stationId,
        lastSyncedAt: devices.lastSyncedAt,
      })
      .from(devices)
      .where(and(isNull(devices.revokedAt), isNotNull(devices.lastSyncedAt)));
    if (rows.length === 0) return { raised: [], next: null };
    const trading = new Set(
      (
        await tx
          .selectDistinct({ stationId: shifts.stationId })
          .from(shifts)
          .where(eq(shifts.status, 'open'))
      ).map(({ stationId }) => stationId),
    );
    const raised: Raise[] = [];
    let next: Date | null = null;
    for (const device of rows) {
      const last = device.lastSyncedAt!;
      if (!isDeviceSilent(last, now)) {
        const due = new Date(last.getTime() + DEVICE_SILENT_MS + 1000);
        if (!next || due < next) next = due;
        continue;
      }
      if (!trading.has(device.stationId)) continue;
      raised.push({
        stationId: device.stationId,
        type: 'device_not_synced',
        entityType: 'device',
        entityId: device.id,
        dedupeKey: `device_not_synced:${device.id}:${last.toISOString()}`,
        params: { device: device.name },
        to: await this.managersOrOwners(tx, device.stationId),
      });
    }
    return { raised, next };
  }

  private async dippers(tx: TenantTx, stationId: string): Promise<string[]> {
    const staff = await this.notifications.withRoles(tx, stationId, [
      'station_manager',
      'storekeeper',
    ]);
    return staff.length > 0 ? staff : this.notifications.holders(tx, SHIFT_ALERTS_TO, stationId);
  }

  private async managersOrOwners(tx: TenantTx, stationId: string): Promise<string[]> {
    const managers = await this.notifications.managers(tx, stationId);
    return managers.length > 0
      ? managers
      : this.notifications.holders(tx, SHIFT_ALERTS_TO, stationId);
  }
}

type TankRow = {
  id: string;
  stationId: string;
  name: string;
  capacityMilli: bigint;
  lowLevelMilli: bigint | null;
  lowLevelPercent: number | null;
  unit: string;
};
