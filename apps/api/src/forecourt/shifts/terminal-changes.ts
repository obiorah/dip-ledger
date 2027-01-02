// PRD-GAPS No. 10 (ADR 0038): the rules for a card terminal's total that replaces an earlier one, and how a report
// shows it. One place for the totals of a shift, a day and a till.
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { and, asc, eq, isNull, sql, tenants, terminalTotals, type TenantTx } from '@dip-ledger/db';
import {
  formatNaira,
  terminalChanges,
  terminalTotalsSettled,
  terminalTotalToReplace,
  type RoleAssignment,
  type TerminalTotal,
} from '@dip-ledger/domain';
import type { SyncToken, TerminalChangeItem } from '@dip-ledger/contracts';
import { namesOf } from './shift-records.js';
import { SyncRejection, type SyncFlag } from '../../sync/sync-handlers.js';

/** DEV-09: a manager should know of a total that changed without a reason, or reached the server after its day. */
export const TERMINAL_TOTAL_CHANGED = 'TERMINAL_TOTAL_CHANGED';

/** An entry of a total as the database keeps it. */
export interface KeptTotal extends TerminalTotal {
  id: string;
  reason: string | null;
  createdBy: string;
  receivedAt: Date;
}

export const isOwner = (assignments: readonly RoleAssignment[]) =>
  assignments.some((each) => each.role === 'owner');

export async function dayStartOf(tx: TenantTx): Promise<string> {
  const [tenant] = await tx.select({ dayStart: tenants.tradingDayStart }).from(tenants);
  return tenant!.dayStart;
}

/** Two totals of one terminal wait for each other, so that the second always sees what it replaces. */
export async function holdTerminal(tx: TenantTx, scope: string, label: string): Promise<void> {
  const key = `terminal ${scope} ${label.trim().toLowerCase()}`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

/**
 * What a new total replaces, or null. Refuses it once the day has ended, unless by an owner, and in the back office
 * without a reason. From a phone a missing reason is accepted and flagged: it may not have known of the total before.
 */
export async function replacing(
  tx: TenantTx,
  entries: readonly KeptTotal[],
  entry: {
    label: string;
    totalKobo: bigint;
    reason: string | null;
    tradingDay: string;
    /** When it was made, by the phone's clock for a phone. */
    at: Date;
    fromDevice: boolean;
    assignments: readonly RoleAssignment[];
  },
): Promise<{ before: KeptTotal | null; flag: SyncFlag | undefined }> {
  const before = terminalTotalToReplace(entries, entry.label);
  // One made before the total that stands only adds to what was before it.
  if (!before || before.totalKobo === entry.totalKobo || before.enteredAt > entry.at)
    return { before: null, flag: undefined };
  const dayStart = await dayStartOf(tx);
  const settled = (when: Date) => terminalTotalsSettled(entry.tradingDay, dayStart, when);
  if (settled(entry.at) && !isOwner(entry.assignments))
    throw new SyncRejection(
      'OWNER_REQUIRED',
      'The trading day has ended, so only an owner can change a terminal’s total.',
    );
  const was = `${entry.label}: ₦${formatNaira(entry.totalKobo)} in place of ₦${formatNaira(before.totalKobo)}`;
  if (!entry.reason && !entry.fromDevice)
    throw new SyncRejection('REASON_REQUIRED', `${was}. Say why the total changes.`);
  const late = entry.fromDevice && !settled(entry.at) && settled(new Date());
  const notes = [
    ...(late ? ['It was entered before the trading day ended and arrived after.'] : []),
    ...(entry.reason ? [] : ['No reason was given.']),
  ];
  return {
    before,
    flag: notes.length
      ? { code: TERMINAL_TOTAL_CHANGED, reason: `${was}. ${notes.join(' ')}` }
      : undefined,
  };
}

/** A refused total, as the back office answers it. */
export function terminalRefusal(error: unknown): unknown {
  if (!(error instanceof SyncRejection)) return error;
  const body = { code: error.code, message: error.reason };
  if (error.code === 'NOT_FOUND') return new NotFoundException(body);
  if (error.code === 'PERMISSION_DENIED' || error.code === 'OWNER_REQUIRED')
    return new ForbiddenException(body);
  return new BadRequestException(body);
}

/** SHF-13: the changes of a terminal's total, as its report shows them. */
export function changeItems(
  entries: readonly KeptTotal[],
  label: string,
  about: { tradingDay: string; dayStart: string; name: (userId: string) => string | null },
): TerminalChangeItem[] {
  const settled = (when: Date) => terminalTotalsSettled(about.tradingDay, about.dayStart, when);
  return terminalChanges(entries, label).map(({ before, entry }) => ({
    beforeKobo: before.totalKobo.toString(),
    totalKobo: entry.totalKobo.toString(),
    at: entry.enteredAt.toISOString(),
    byName: about.name(entry.createdBy),
    reason: entry.reason,
    late: !settled(entry.enteredAt) && settled(entry.receivedAt),
  }));
}

/** ADR 0038: who, why and "arrived late" for the totals on the station's phones that replaced another. */
export async function terminalNotes(
  tx: TenantTx,
  stationId: string,
): Promise<NonNullable<SyncToken['terminalNotes']>> {
  const kept = await tx
    .select()
    .from(terminalTotals)
    .where(and(eq(terminalTotals.stationId, stationId), isNull(terminalTotals.offDeviceAt)))
    .orderBy(asc(terminalTotals.enteredAt), asc(terminalTotals.id));
  const scopes = new Map<string, typeof kept>();
  for (const entry of kept) {
    const key = entry.shiftId ?? entry.tradingDay;
    scopes.set(key, [...(scopes.get(key) ?? []), entry]);
  }
  const changed = [...scopes.values()].flatMap((entries) => {
    const labels = new Set(entries.map(({ label }) => label.trim().toLowerCase()));
    return [...labels].flatMap((label) =>
      terminalChanges(entries, label).map(({ entry }) => entry),
    );
  });
  if (changed.length === 0) return [];
  const dayStart = await dayStartOf(tx);
  const name = await namesOf(
    tx,
    changed.map(({ createdBy }) => createdBy),
  );
  return changed.map((entry) => ({
    id: entry.id,
    byName: name(entry.createdBy),
    reason: entry.reason,
    late:
      !terminalTotalsSettled(entry.tradingDay, dayStart, entry.enteredAt) &&
      terminalTotalsSettled(entry.tradingDay, dayStart, entry.receivedAt),
  }));
}
