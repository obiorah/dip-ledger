import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import {
  and,
  eq,
  shifts,
  stations,
  terminalTotals,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import { terminalTotalUpload, type terminalTotalInput } from '@dip-ledger/contracts';
import { AuditService, type AuditActor } from '../../audit/audit.service.js';
import type { TenantAuth } from '../../common/http.js';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { actorOf, tenantContext } from '../../staff/staff-access.js';
import { auditActorFor, SyncHandlerRegistry, SyncRejection } from '../../sync/sync-handlers.js';
import { closesForOthers, newRecord, tradingDayAt } from './shift-records.js';

type Entry = (typeof terminalTotalUpload)['_output'];
type Input = (typeof terminalTotalInput)['_output'];

/**
 * SHF-13: a card terminal's end-of-day total, from the app or the back office. Wrong entries are followed by
 * another one for the same label; the last counts.
 * SHF-13's optional photo of the terminal's summary is sent on its own after the total (documents).
 */
@Injectable()
export class TerminalTotalsService implements OnModuleInit {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly handlers: SyncHandlerRegistry,
  ) {}

  onModuleInit(): void {
    this.handlers.register('terminal_totals', {
      permission: 'shift.close',
      entitlement: 'forecourt.shifts',
      apply: (tx, entry, context) =>
        this.record(tx, entry.id, newRecord(entry, terminalTotalUpload), context, {
          stationId: context.stationId,
          deviceId: context.deviceId,
          at: context.deviceAt,
          actor: auditActorFor(context),
        }),
    });
  }

  /** Returns the total's id, for its photo (SHF-13). */
  async enter(auth: TenantAuth, input: Input): Promise<{ id: string }> {
    const id = randomUUID();
    const entry: Entry = {
      shift_id: input.shiftId,
      trading_day: input.tradingDay,
      label: input.label,
      total_kobo: input.totalKobo,
    };
    try {
      await this.db.withTenant(tenantContext(auth), (tx) =>
        this.record(tx, id, entry, auth, {
          stationId: input.stationId,
          deviceId: null,
          at: new Date(),
          actor: actorOf(auth),
        }),
      );
    } catch (error) {
      if (!(error instanceof SyncRejection)) throw error;
      const body = { code: error.code, message: error.reason };
      if (error.code === 'NOT_FOUND') throw new NotFoundException(body);
      if (error.code === 'PERMISSION_DENIED') throw new ForbiddenException(body);
      throw new BadRequestException(body);
    }
    return { id };
  }

  private async record(
    tx: TenantTx,
    id: string,
    entry: Entry,
    by: Pick<TenantAuth, 'userId' | 'assignments'>,
    from: { stationId: string; deviceId: string | null; at: Date; actor: AuditActor },
  ) {
    // SHF-13: "the manager enters". ROLE-02 gives attendants shift.close for their own shift only.
    if (!closesForOthers({ assignments: by.assignments, stationId: from.stationId }))
      throw new SyncRejection('PERMISSION_DENIED', 'A manager enters the card terminal totals.');
    const [station] = await tx
      .select({ tenantId: stations.tenantId })
      .from(stations)
      .where(eq(stations.id, from.stationId));
    if (!station) throw new SyncRejection('NOT_FOUND', 'There is no such station.');
    let tradingDay = entry.trading_day;
    if (entry.shift_id) {
      const [shift] = await tx
        .select({ tradingDay: shifts.tradingDay })
        .from(shifts)
        .where(and(eq(shifts.id, entry.shift_id), eq(shifts.stationId, from.stationId)));
      if (!shift) throw new SyncRejection('NOT_FOUND', 'There is no such shift at this station.');
      tradingDay = shift.tradingDay;
    } else if (tradingDay > (await tradingDayAt(tx, from.at)))
      throw new SyncRejection('INVALID_RECORD', 'That trading day has not started yet.');
    await tx.insert(terminalTotals).values({
      id,
      tenantId: station.tenantId,
      stationId: from.stationId,
      tradingDay,
      shiftId: entry.shift_id,
      label: entry.label,
      totalKobo: entry.total_kobo,
      enteredAt: from.at,
      createdBy: by.userId,
      deviceId: from.deviceId,
    });
    await this.audit.record(tx, from.actor, {
      action: 'shift.terminal_total',
      entityType: 'terminal_total',
      entityId: id,
      stationId: from.stationId,
      before: null,
      after: {
        tradingDay,
        shiftId: entry.shift_id,
        label: entry.label,
        totalKobo: entry.total_kobo.toString(),
      },
      ...(from.deviceId ? { deviceAt: from.at } : {}),
    });
  }
}
