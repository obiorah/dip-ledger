import { randomUUID } from 'node:crypto';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  martReturns,
  martSalePayments,
  martSales,
  martSaleVoids,
  ne,
  sql,
  tillSessions,
  tillTerminalTotals,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import { effectiveGrant, standingTerminalTotals, type RoleAssignment } from '@dip-ledger/domain';
import type { SyncToken, TillTerminalInput } from '@dip-ledger/contracts';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { groupBy } from '../common/group-by.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import {
  holdTerminal,
  replacing,
  terminalRefusal,
  type KeptTotal,
} from '../forecourt/shifts/terminal-changes.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import { SyncRejection, type SyncFlag } from '../sync/sync-handlers.js';
import { managesHere } from './till-records.js';

type Till = typeof tillSessions.$inferSelect;

/** Every entry for these shop tills' card terminals, oldest first. */
export async function tillTerminalEntries(
  tx: TenantTx,
  tillIds: readonly string[],
): Promise<Map<string, KeptTotal[]>> {
  if (tillIds.length === 0) return new Map();
  const rows = await tx
    .select()
    .from(tillTerminalTotals)
    .where(inArray(tillTerminalTotals.tillSessionId, [...tillIds]))
    .orderBy(asc(tillTerminalTotals.enteredAt), asc(tillTerminalTotals.id));
  return groupBy(rows, ({ tillSessionId }) => tillSessionId);
}

/**
 * PRD-GAPS No. 112 (ADR 0038): the closed shop tills still on the station's phones, with their card sales and terminal
 * totals, so that a phone checks a terminal shared with the forecourt as the server does.
 */
export async function shopTillCards(
  tx: TenantTx,
  stationId: string,
): Promise<NonNullable<SyncToken['shopTills']>> {
  const card = (of: 'paid' | 'refunded') =>
    of === 'paid'
      ? sql`coalesce((SELECT sum(${martSalePayments.amountKobo}) FROM ${martSalePayments}
          JOIN ${martSales} ON ${martSales.id} = ${martSalePayments.saleId}
          LEFT JOIN ${martSaleVoids} ON ${martSaleVoids.saleId} = ${martSales.id}
          WHERE ${martSales.tillSessionId} = ${tillSessions.id} AND ${martSalePayments.method} = 'card'
            AND ${martSaleVoids.id} IS NULL), 0)`
      : sql`coalesce((SELECT sum(${martReturns.refundKobo}) FROM ${martReturns}
          WHERE ${martReturns.tillSessionId} = ${tillSessions.id} AND ${martReturns.refundMethod} = 'card'), 0)`;
  const tills = await tx
    .select({
      tillId: tillSessions.id,
      tradingDay: tillSessions.tradingDay,
      cardKobo: sql<string>`(${card('paid')} - ${card('refunded')})::text`,
    })
    .from(tillSessions)
    .where(
      and(
        eq(tillSessions.stationId, stationId),
        isNull(tillSessions.shiftId),
        isNull(tillSessions.offDeviceAt),
        ne(tillSessions.status, 'open'),
      ),
    );
  const entries = await tillTerminalEntries(
    tx,
    tills.map(({ tillId }) => tillId),
  );
  return tills.map((till) => ({
    ...till,
    terminals: standingTerminalTotals(entries.get(till.tillId) ?? []).map((total) => ({
      label: total.label,
      totalKobo: total.totalKobo.toString(),
      enteredAt: total.enteredAt.toISOString(),
    })),
  }));
}

/** PRD-GAPS No. 112 (ADR 0038): the card terminals of a shop till, entered at its close or later by a manager. */
@Injectable()
export class TillTerminalsService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
  ) {}

  /**
   * The totals sent with a till's count. They never keep a till from closing: on a recount a total that may not be
   * replaced any more is left as it was, and the change is flagged for a manager.
   */
  async atClose(
    tx: TenantTx,
    till: Till,
    totals: readonly { label: string; total_kobo: bigint }[],
    by: { userId: string; assignments: RoleAssignment[]; deviceId: string; at: Date },
    actor: AuditActor,
  ): Promise<SyncFlag | undefined> {
    const last = new Map(totals.map((total) => [total.label.toLowerCase(), total]));
    const flags: SyncFlag[] = [];
    for (const { label, total_kobo: totalKobo } of last.values()) {
      try {
        const flag = await this.record(
          tx,
          till,
          { label, totalKobo, reason: RECOUNTED },
          by,
          actor,
        );
        if (flag) flags.push(flag);
      } catch (error) {
        if (!(error instanceof SyncRejection)) throw error;
        flags.push({ code: 'TERMINAL_TOTAL_CHANGED', reason: `${label}: ${error.reason}` });
      }
    }
    return flags.length
      ? { code: flags[0]!.code, reason: flags.map(({ reason }) => reason).join(' ') }
      : undefined;
  }

  /** A manager of the station enters or corrects one in the back office; after the trading day only an owner corrects. */
  async enter(auth: TenantAuth, tillId: string, input: TillTerminalInput): Promise<void> {
    await this.db.withTenant(tenantContext(auth), async (tx) => {
      const [till] = await tx
        .select()
        .from(tillSessions)
        .where(eq(tillSessions.id, tillId))
        .for('update');
      if (!till || !effectiveGrant(auth.assignments, 'reports.station.view', till.stationId))
        throw new NotFoundException('No such till');
      try {
        if (!managesHere(auth.assignments, 'till.close', till.stationId))
          throw new SyncRejection(
            'PERMISSION_DENIED',
            'A manager enters the card terminal totals.',
          );
        if (till.shiftId)
          throw new SyncRejection(
            'FORECOURT_TILL',
            'Its card sales are checked with its shift. Enter the terminal’s total there.',
          );
        if (till.status === 'open')
          throw new SyncRejection('TILL_OPEN', 'The till is still open. Enter it after the close.');
        await this.record(
          tx,
          till,
          input,
          {
            userId: auth.userId,
            assignments: auth.assignments,
            deviceId: null,
            at: new Date(),
          },
          actorOf(auth),
        );
      } catch (error) {
        throw terminalRefusal(error);
      }
    });
  }

  private async record(
    tx: TenantTx,
    till: Till,
    entry: { label: string; totalKobo: bigint; reason: string | null },
    by: { userId: string; assignments: RoleAssignment[]; deviceId: string | null; at: Date },
    actor: AuditActor,
  ): Promise<SyncFlag | undefined> {
    await holdTerminal(tx, till.id, entry.label);
    const kept = (await tillTerminalEntries(tx, [till.id])).get(till.id) ?? [];
    const key = entry.label.toLowerCase();
    const standing = standingTerminalTotals(kept).find(({ label }) => label.toLowerCase() === key);
    // A recount sends every terminal again: one that did not change is not entered twice.
    if (standing && standing.totalKobo === entry.totalKobo) return undefined;
    const { before, flag } = await replacing(tx, kept, {
      ...entry,
      tradingDay: till.tradingDay,
      at: by.at,
      fromDevice: by.deviceId !== null,
      assignments: by.assignments,
    });
    const id = randomUUID();
    const reason = before ? entry.reason : null;
    await tx.insert(tillTerminalTotals).values({
      id,
      tenantId: till.tenantId,
      stationId: till.stationId,
      tillSessionId: till.id,
      label: entry.label,
      totalKobo: entry.totalKobo,
      reason,
      enteredAt: by.at,
      createdBy: by.userId,
      deviceId: by.deviceId,
    });
    await this.audit.record(tx, actor, {
      action: 'till.terminal_total',
      entityType: 'till_terminal_total',
      entityId: id,
      stationId: till.stationId,
      before: before ? { totalKobo: before.totalKobo.toString(), id: before.id } : null,
      after: {
        tillSessionId: till.id,
        label: entry.label,
        totalKobo: entry.totalKobo.toString(),
      },
      ...(reason ? { reason } : {}),
      ...(by.deviceId ? { deviceAt: by.at } : {}),
    });
    return flag;
  }
}

const RECOUNTED = 'The till was counted again.';
