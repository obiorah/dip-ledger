import { Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { and, eq, isNull, lt, or, pumpServiceEvents, pumps, type TenantTx } from '@dip-ledger/db';
import { pumpServiceInput } from '@dip-ledger/contracts';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { auditActorFor, SyncHandlerRegistry, SyncRejection } from '../sync/sync-handlers.js';

export interface PumpServiceChange {
  /** Made on the device for a change made there (DEV-05). */
  id?: string;
  pumpId: string;
  /** Set for a device, which may only change its own station's pumps. */
  stationId?: string;
  outOfService: boolean;
  reason: string | null;
  at: Date;
}

/** SET-06, SET-S4: takes a pump out of service or puts it back, from the web or from a device. */
@Injectable()
export class PumpServiceService implements OnModuleInit {
  constructor(
    private readonly audit: AuditService,
    private readonly handlers: SyncHandlerRegistry,
  ) {}

  onModuleInit(): void {
    this.handlers.register('pump_service_events', {
      permission: 'pump.service.set',
      entitlement: 'forecourt.shifts',
      apply: async (tx, entry, context) => {
        if (entry.op !== 'PUT')
          throw new SyncRejection('INVALID_OPERATION', 'A pump service record is never changed.');
        const change = {
          outOfService: [1, true].includes(entry.data.out_of_service as number | boolean),
          reason: entry.data.reason ?? null,
        };
        // An app before 0.3.0 asks no reason for going back in service. What it recorded is kept, without one.
        const fromOldApp = !change.outOfService && change.reason === null;
        const input = fromOldApp ? null : pumpServiceInput.safeParse(change);
        if (input && !input.success)
          throw new SyncRejection('INVALID_RECORD', input.error.issues[0]!.message);
        if (typeof entry.data.pump_id !== 'string' || !UUID.test(entry.data.pump_id))
          throw new SyncRejection('INVALID_RECORD', 'The pump is missing.');
        try {
          await this.record(tx, auditActorFor(context), {
            outOfService: change.outOfService,
            reason: input?.data.reason ?? null,
            id: entry.id,
            pumpId: entry.data.pump_id,
            stationId: context.stationId,
            at: context.deviceAt,
          });
        } catch (error) {
          if (error instanceof NotFoundException)
            throw new SyncRejection('NOT_FOUND', 'This pump is not at this station any more.');
          throw error;
        }
      },
    });
  }

  async record(tx: TenantTx, actor: AuditActor, change: PumpServiceChange): Promise<void> {
    const [pump] = await tx
      .select()
      .from(pumps)
      .where(
        and(
          eq(pumps.id, change.pumpId),
          isNull(pumps.archivedAt),
          change.stationId ? eq(pumps.stationId, change.stationId) : undefined,
        ),
      )
      .for('update');
    if (!pump) throw new NotFoundException('No such pump');
    const [event] = await tx
      .insert(pumpServiceEvents)
      .values({
        id: change.id,
        tenantId: actor.tenantId,
        stationId: pump.stationId,
        pumpId: pump.id,
        outOfService: change.outOfService,
        reason: change.reason,
        createdBy: actor.userId!,
        createdAt: change.at,
        deviceId: actor.deviceId,
      })
      .returning({ id: pumpServiceEvents.id });
    // A change that arrives after a newer one is kept in the history and does not undo it.
    const applied = await tx
      .update(pumps)
      .set({
        outOfServiceAt: change.outOfService ? change.at : null,
        outOfServiceReason: change.outOfService ? change.reason : null,
        serviceChangedAt: change.at,
      })
      .where(
        and(
          eq(pumps.id, pump.id),
          or(isNull(pumps.serviceChangedAt), lt(pumps.serviceChangedAt, change.at)),
        ),
      )
      .returning({ id: pumps.id });
    await this.audit.record(tx, actor, {
      action: change.outOfService ? 'pump.out_of_service' : 'pump.in_service',
      entityType: 'pump',
      entityId: pump.id,
      stationId: pump.stationId,
      before: { outOfService: pump.outOfServiceAt !== null, reason: pump.outOfServiceReason },
      after: {
        eventId: event!.id,
        outOfService: change.outOfService,
        ...(applied.length === 0 ? { supersededByNewerChange: true } : {}),
      },
      reason: change.reason,
      deviceAt: actor.deviceId ? change.at : null,
    });
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
