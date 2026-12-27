import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  and,
  dips,
  eq,
  inArray,
  or,
  products,
  stations,
  tankLedger,
  tankTransferArrivals,
  tankTransfers,
  tanks,
  type TenantTx,
} from '@dip-ledger/db';
import { formatVolume } from '@dip-ledger/domain';
import { transferArrivalUpload, transferUpload } from '@dip-ledger/contracts';
import { AuditService } from '../../audit/audit.service.js';
import {
  auditActorFor,
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
} from '../../sync/sync-handlers.js';
import { newRecord, tradingDayAt } from '../shifts/shift-records.js';

type Transfer = (typeof transferUpload)['_output'];
type Arrival = (typeof transferArrivalUpload)['_output'];

const unitOf = (unit: string) => (unit === 'litre' ? 'L' : unit);

/**
 * WET-13: fuel moved from one tank to another of the same product, at the same station or another of the
 * business. The sending station records it with its tank's dips before and after, and the stock leaves that
 * tank then. The receiving station records the arrival with its own tank's dips, and the stock enters then
 * (CTO default, 26 Dec 2026). Both go into the tank ledger in the transaction that records them.
 */
@Injectable()
export class TransfersService implements OnModuleInit {
  constructor(
    private readonly audit: AuditService,
    private readonly handlers: SyncHandlerRegistry,
  ) {}

  onModuleInit(): void {
    // TODO(PRD-GAP) default: a transfer is recorded by delivery.receive at the sending station; the receiver
    // records the arrival dips with delivery.receive at its own station.
    this.handlers.register('tank_transfers', {
      permission: 'delivery.receive',
      entitlement: 'forecourt.shifts',
      apply: async (tx, entry, context) => {
        await this.send(tx, entry.id, newRecord(entry, transferUpload), context);
      },
    });
    this.handlers.register('tank_transfer_arrivals', {
      permission: 'delivery.receive',
      entitlement: 'forecourt.shifts',
      apply: async (tx, entry, context) => {
        await this.arrive(tx, entry.id, newRecord(entry, transferArrivalUpload), context);
      },
    });
  }

  /** The two dips of a transfer's tank, checked: of that tank at this station, before then after, unused. */
  private async dipsOf(
    tx: TenantTx,
    context: SyncContext,
    tank: { id: string; name: string },
    beforeId: string,
    afterId: string,
  ) {
    const rows = await tx
      .select({
        id: dips.id,
        tankId: dips.tankId,
        purpose: dips.purpose,
        volumeMilli: dips.volumeMilli,
        dippedAt: dips.dippedAt,
      })
      .from(dips)
      .where(and(inArray(dips.id, [beforeId, afterId]), eq(dips.stationId, context.stationId)));
    const before = rows.find((dip) => dip.id === beforeId);
    const after = rows.find((dip) => dip.id === afterId);
    if (!before || !after)
      throw new SyncRejection('NOT_FOUND', `A dip of ${tank.name} for this transfer is missing.`);
    if (before.tankId !== tank.id || after.tankId !== tank.id)
      throw new SyncRejection('INVALID_RECORD', `A dip of this transfer is not of ${tank.name}.`);
    if (before.purpose !== 'transfer_before' || after.purpose !== 'transfer_after')
      throw new SyncRejection(
        'INVALID_RECORD',
        `${tank.name}'s dips must be taken before and after the transfer.`,
      );
    if (after.dippedAt < before.dippedAt)
      throw new SyncRejection(
        'INVALID_RECORD',
        `${tank.name}'s dip after the transfer was taken before the one before it.`,
      );
    const ids = [beforeId, afterId];
    const [sent] = await tx
      .select({ id: tankTransfers.id })
      .from(tankTransfers)
      .where(or(inArray(tankTransfers.beforeDipId, ids), inArray(tankTransfers.afterDipId, ids)))
      .limit(1);
    const [arrived] = await tx
      .select({ id: tankTransferArrivals.id })
      .from(tankTransferArrivals)
      .where(
        or(
          inArray(tankTransferArrivals.beforeDipId, ids),
          inArray(tankTransferArrivals.afterDipId, ids),
        ),
      )
      .limit(1);
    if (sent || arrived)
      throw new SyncRejection('INVALID_RECORD', 'A dip of this transfer belongs to another one.');
    return { before, after };
  }

  private async send(tx: TenantTx, id: string, transfer: Transfer, context: SyncContext) {
    const tankRows = await tx
      .select({
        id: tanks.id,
        name: tanks.name,
        stationId: tanks.stationId,
        productId: tanks.productId,
        archivedAt: tanks.archivedAt,
        productName: products.name,
        unit: products.unit,
      })
      .from(tanks)
      .innerJoin(products, eq(products.id, tanks.productId))
      .where(inArray(tanks.id, [transfer.from_tank_id, transfer.to_tank_id]));
    const from = tankRows.find(
      (tank) => tank.id === transfer.from_tank_id && tank.stationId === context.stationId,
    );
    if (!from) throw new SyncRejection('NOT_FOUND', 'There is no such tank at this station.');
    const to = tankRows.find(
      (tank) => tank.id === transfer.to_tank_id && tank.stationId === transfer.to_station_id,
    );
    if (!to) throw new SyncRejection('NOT_FOUND', 'There is no such tank to transfer into.');
    const [toStation] = await tx
      .select({ archivedAt: stations.archivedAt })
      .from(stations)
      .where(eq(stations.id, transfer.to_station_id));
    if (!toStation || toStation.archivedAt)
      throw new SyncRejection('NOT_FOUND', 'There is no such station to transfer to.');
    for (const tank of [from, to])
      if (tank.archivedAt && tank.archivedAt <= transfer.sent_at)
        throw new SyncRejection(
          'INVALID_RECORD',
          `${tank.name} was archived before this transfer.`,
        );
    if (from.productId !== to.productId)
      throw new SyncRejection('INVALID_RECORD', `${to.name} doesn't hold ${from.productName}.`);
    const byRoad = transfer.to_station_id !== context.stationId;
    // TODO(PRD-GAP) default: a transfer to another station goes by road and needs the truck and driver.
    if (byRoad && (!transfer.truck_no || !transfer.driver_name))
      throw new SyncRejection(
        'INVALID_RECORD',
        'A transfer to another station needs the truck number and the driver.',
      );

    const { before, after } = await this.dipsOf(
      tx,
      context,
      from,
      transfer.before_dip_id,
      transfer.after_dip_id,
    );
    // TODO(PRD-GAP) default: nothing is sold from the tank during a transfer; its dips alone give the litres.
    const sentMilli = before.volumeMilli - after.volumeMilli;
    if (sentMilli <= 0n)
      throw new SyncRejection(
        'INVALID_RECORD',
        `The dips of ${from.name} show nothing sent: the dip after must be lower than the dip before.`,
      );

    const tradingDay = await tradingDayAt(tx, transfer.sent_at);
    await tx.insert(tankTransfers).values({
      id,
      tenantId: context.tenantId,
      stationId: context.stationId,
      fromTankId: from.id,
      toStationId: transfer.to_station_id,
      toTankId: to.id,
      productId: from.productId,
      beforeDipId: before.id,
      afterDipId: after.id,
      sentMilli,
      truckNo: transfer.truck_no,
      driverName: transfer.driver_name,
      sentAt: transfer.sent_at,
      tradingDay,
      createdBy: context.userId,
      deviceId: context.deviceId,
    });
    await tx.insert(tankLedger).values({
      tenantId: context.tenantId,
      stationId: context.stationId,
      tankId: from.id,
      productId: from.productId,
      entryType: 'transfer_out',
      quantityMilli: -sentMilli,
      tradingDay,
      occurredAt: transfer.sent_at,
      sourceType: 'transfer',
      sourceId: id,
    });
    await this.audit.record(tx, auditActorFor(context), {
      action: 'transfer.send',
      entityType: 'tank_transfer',
      entityId: id,
      stationId: context.stationId,
      before: null,
      after: {
        fromTankId: from.id,
        toStationId: transfer.to_station_id,
        toTankId: to.id,
        sentMilli: sentMilli.toString(),
        unit: unitOf(from.unit),
        byRoad,
        tradingDay,
      },
      deviceAt: context.deviceAt,
    });
  }

  private async arrive(tx: TenantTx, id: string, arrival: Arrival, context: SyncContext) {
    const [transfer] = await tx
      .select({
        id: tankTransfers.id,
        toStationId: tankTransfers.toStationId,
        toTankId: tankTransfers.toTankId,
        productId: tankTransfers.productId,
        sentMilli: tankTransfers.sentMilli,
        sentAt: tankTransfers.sentAt,
      })
      .from(tankTransfers)
      .where(eq(tankTransfers.id, arrival.transfer_id));
    // Another station's transfer is no transfer of this device's.
    if (!transfer || transfer.toStationId !== context.stationId)
      throw new SyncRejection('NOT_FOUND', 'There is no such transfer to this station.');
    const [already] = await tx
      .select({ id: tankTransferArrivals.id })
      .from(tankTransferArrivals)
      .where(eq(tankTransferArrivals.transferId, transfer.id));
    if (already)
      throw new SyncRejection('ALREADY_RECORDED', 'This transfer’s arrival is recorded already.');
    if (arrival.arrived_at < transfer.sentAt)
      throw new SyncRejection('INVALID_RECORD', 'The transfer can’t arrive before it was sent.');
    const [tank] = await tx
      .select({
        id: tanks.id,
        name: tanks.name,
        capacityMilli: tanks.capacityMilli,
        unit: products.unit,
      })
      .from(tanks)
      .innerJoin(products, eq(products.id, tanks.productId))
      .where(and(eq(tanks.id, transfer.toTankId), eq(tanks.stationId, context.stationId)));
    if (!tank) throw new SyncRejection('NOT_FOUND', 'There is no such tank at this station.');
    const unit = unitOf(tank.unit);
    const { before, after } = await this.dipsOf(
      tx,
      context,
      tank,
      arrival.before_dip_id,
      arrival.after_dip_id,
    );
    const receivedMilli = after.volumeMilli - before.volumeMilli;
    if (receivedMilli <= 0n)
      throw new SyncRejection(
        'INVALID_RECORD',
        `The dips of ${tank.name} show nothing received: the dip after must be higher than the dip before.`,
      );
    // WET-05 for a transfer: no more than the room the tank had.
    const roomMilli = tank.capacityMilli - before.volumeMilli;
    if (receivedMilli > roomMilli)
      throw new SyncRejection(
        'INVALID_RECORD',
        `${tank.name} had room for ${formatVolume(roomMilli)} ${unit}; ` +
          `${formatVolume(receivedMilli)} ${unit} is more than that.`,
      );

    const tradingDay = await tradingDayAt(tx, arrival.arrived_at);
    await tx.insert(tankTransferArrivals).values({
      id,
      tenantId: context.tenantId,
      stationId: context.stationId,
      transferId: transfer.id,
      beforeDipId: before.id,
      afterDipId: after.id,
      receivedMilli,
      arrivedAt: arrival.arrived_at,
      tradingDay,
      createdBy: context.userId,
      deviceId: context.deviceId,
    });
    await tx.insert(tankLedger).values({
      tenantId: context.tenantId,
      stationId: context.stationId,
      tankId: tank.id,
      productId: transfer.productId,
      entryType: 'transfer_in',
      quantityMilli: receivedMilli,
      tradingDay,
      occurredAt: arrival.arrived_at,
      sourceType: 'transfer_arrival',
      sourceId: id,
    });
    await this.audit.record(tx, auditActorFor(context), {
      action: 'transfer.arrive',
      entityType: 'tank_transfer',
      entityId: transfer.id,
      stationId: context.stationId,
      before: null,
      after: {
        arrivalId: id,
        toTankId: tank.id,
        sentMilli: transfer.sentMilli.toString(),
        receivedMilli: receivedMilli.toString(),
        // What went missing on the way, or (negative) more than was sent.
        differenceMilli: (transfer.sentMilli - receivedMilli).toString(),
        tradingDay,
      },
      deviceAt: context.deviceAt,
    });
  }
}
