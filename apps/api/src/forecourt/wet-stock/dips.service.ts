import { Injectable, type OnModuleInit } from '@nestjs/common';
import { and, dips, eq, tankCalibrationRows, tanks, type TenantTx } from '@dip-ledger/db';
import { dipVolume } from '@dip-ledger/domain';
import { dipUpload } from '@dip-ledger/contracts';
import { AuditService } from '../../audit/audit.service.js';
import {
  auditActorFor,
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
} from '../../sync/sync-handlers.js';
import { newRecord, tradingDayAt } from '../shifts/shift-records.js';

type Dip = (typeof dipUpload)['_output'];

/**
 * WET-01, BR-WET-01: a dip from the station app. The phone shows the litres from its copy of the chart
 * before saving; the server works them out again from the chart it holds, and refuses a dip outside it.
 * Taken again, a dip is a new row and the latest of its tank, day and purpose counts (WET-02).
 */
@Injectable()
export class DipsService implements OnModuleInit {
  constructor(
    private readonly audit: AuditService,
    private readonly handlers: SyncHandlerRegistry,
  ) {}

  onModuleInit(): void {
    this.handlers.register('dips', {
      permission: 'tank.dip.record',
      entitlement: 'forecourt.shifts',
      apply: async (tx, entry, context) => {
        await this.record(tx, entry.id, newRecord(entry, dipUpload), context);
      },
    });
  }

  /** Records one dip at the device's station; also used by deliveries and transfers for theirs. */
  async record(tx: TenantTx, id: string, dip: Dip, context: SyncContext) {
    const [tank] = await tx
      .select({ name: tanks.name, archivedAt: tanks.archivedAt })
      .from(tanks)
      .where(and(eq(tanks.id, dip.tank_id), eq(tanks.stationId, context.stationId)));
    if (!tank) throw new SyncRejection('NOT_FOUND', 'There is no such tank at this station.');
    if (tank.archivedAt && tank.archivedAt <= context.deviceAt)
      throw new SyncRejection('INVALID_RECORD', `${tank.name} was archived before this dip.`);
    const chart = await tx
      .select({ dipMm: tankCalibrationRows.dipMm, volumeMilli: tankCalibrationRows.volumeMilli })
      .from(tankCalibrationRows)
      .where(eq(tankCalibrationRows.tankId, dip.tank_id));
    const volume = dipVolume(chart, dip.dip_mm);
    if (!volume.ok)
      throw new SyncRejection(
        'INVALID_RECORD',
        volume.reason === 'outside_chart'
          ? `${tank.name}'s chart runs from ${volume.minMm} to ${volume.maxMm} mm; ${dip.dip_mm} mm is outside it.`
          : volume.reason === 'no_chart'
            ? `${tank.name} has no calibration chart yet.`
            : 'Type the dip in whole millimetres.',
      );
    const tradingDay = await tradingDayAt(tx, context.deviceAt);
    await tx.insert(dips).values({
      id,
      tenantId: context.tenantId,
      stationId: context.stationId,
      tankId: dip.tank_id,
      purpose: dip.purpose,
      dipMm: dip.dip_mm,
      waterMm: dip.water_mm,
      volumeMilli: volume.volumeMilli,
      dippedAt: context.deviceAt,
      tradingDay,
      createdBy: context.userId,
      deviceId: context.deviceId,
    });
    await this.audit.record(tx, auditActorFor(context), {
      action: 'tank.dip',
      entityType: 'dip',
      entityId: id,
      stationId: context.stationId,
      before: null,
      after: {
        tankId: dip.tank_id,
        purpose: dip.purpose,
        dipMm: dip.dip_mm,
        waterMm: dip.water_mm,
        volumeMilli: volume.volumeMilli.toString(),
        tradingDay,
      },
      deviceAt: context.deviceAt,
    });
    return { volumeMilli: volume.volumeMilli, tradingDay };
  }
}
