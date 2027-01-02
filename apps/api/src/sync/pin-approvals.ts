import { pinApprovals, type TenantTx } from '@dip-ledger/db';
import { APPROVER_TO_CHECK, type PinApprovalKind } from '@dip-ledger/contracts';
import type { RoleAssignment } from '@dip-ledger/domain';
import { hasUsedDevice, rolesAt } from '../staff/staff-access.js';
import type { SyncContext, SyncFlag } from './sync-handlers.js';

// SHF-06, POS-06, POS-08, POS-09 (CTO, 2 Jan 2027): what a manager approved with their PIN on a phone. The phone checks
// the PIN, also offline, and the record names the manager. It counts as it was made; the manager named sees it under
// "Approved with your PIN", and a name that does not fit is flagged at once.

/** Who a record names, and why a manager should look at it. */
export interface NamedApprover {
  /** null when the record names nobody of this business. */
  userId: string | null;
  problem: string | null;
}

/** The person a record names as the one who approved it, and whether they could have. */
export async function namedApprover(
  tx: TenantTx,
  named: string,
  allowed: (roles: RoleAssignment[]) => boolean,
  context: SyncContext,
): Promise<NamedApprover> {
  const roles = await rolesAt(tx, named, context.deviceAt);
  if (!roles) return { userId: null, problem: 'It names nobody of this business.' };
  const problem =
    // ROLE-03, BR-APR-04: nobody approves their own.
    named === context.userId
      ? 'The person named made the record too.'
      : !allowed(roles.then)
        ? 'The person named had no right to approve this at this station.'
        : !(await hasUsedDevice(tx, named, context.deviceId))
          ? 'The person named has never signed in on this phone.'
          : !allowed(roles.now)
            ? 'The person named has left or lost the right since, so cannot be asked on this list.'
            : null;
  return { userId: named, problem };
}

export interface PinApproved {
  kind: PinApprovalKind;
  /** The synced table and the id of the record that names the approver. */
  table: string;
  recordId: string;
  amountKobo: bigint;
  /** What it was, such as "Receipt KJ-01-000123". */
  about: string;
}

/** Keeps the approval for the person named, in the record's own transaction. Returns the flag when one is due. */
export async function keepPinApproval(
  tx: TenantTx,
  approver: NamedApprover | null,
  context: SyncContext,
  what: PinApproved,
): Promise<SyncFlag | undefined> {
  if (!approver) return undefined;
  if (approver.userId)
    await tx.insert(pinApprovals).values({
      tenantId: context.tenantId,
      stationId: context.stationId,
      deviceId: context.deviceId,
      kind: what.kind,
      tableName: what.table,
      recordId: what.recordId,
      amountKobo: what.amountKobo,
      about: what.about,
      approverId: approver.userId,
      askedBy: context.userId,
      approvedAt: context.deviceAt,
      problem: approver.problem,
    });
  return approver.problem
    ? {
        code: APPROVER_TO_CHECK,
        reason: `Check who approved this. ${approver.problem} The record counts as it is.`,
      }
    : undefined;
}

/** Two notes on one record: the first one's code, and the reasons of both. */
export function bothFlags(
  first: SyncFlag | undefined,
  second: SyncFlag | undefined,
): SyncFlag | undefined {
  if (!first || !second) return first ?? second;
  return { code: first.code, reason: `${first.reason} ${second.reason}` };
}
