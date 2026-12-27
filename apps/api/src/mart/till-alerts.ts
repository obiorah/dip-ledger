import type { TenantTx } from '@dip-ledger/db';
import type { NotificationParams, NotificationType } from '@dip-ledger/domain';
import { namesOf } from '../forecourt/shifts/shift-records.js';
import type { NotificationsService } from '../notifications/notifications.service.js';

// POS-11, NOT-03: a till's cash difference tells people as a shift's does (ShiftAlertsService.counted and
// .decided): the same types and the same who-hears rules, about the till (`record: 'till'`), so the inbox
// opens the till rather than a shift.

interface Till {
  id: string;
  tenantId: string;
  stationId: string;
  cashierId: string;
}

async function cashier(tx: TenantTx, till: Till): Promise<NotificationParams> {
  const person = (await namesOf(tx, [till.cashierId]))(till.cashierId);
  return { record: 'till', ...(person ? { person } : {}) };
}

/** BR-SHF-08's bands: a manager or an owner decides, and above the second limit the managers know. */
export async function tillCounted(
  notifications: NotificationsService,
  tx: TenantTx,
  till: Till,
  count: { closingId: string; band: string; varianceKobo: bigint; by: string },
) {
  if (count.band === 'automatic') return;
  const params = { ...(await cashier(tx, till)), varianceKobo: count.varianceKobo.toString() };
  const approvers = (tier: 'tier1' | 'tier2') =>
    notifications.holders(tx, `shift.variance.approve.${tier}`, till.stationId);
  const raise = (type: NotificationType, to: string[]) =>
    notifications.raise(tx, {
      tenantId: till.tenantId,
      stationId: till.stationId,
      type,
      entityType: 'till_session',
      entityId: till.id,
      dedupeKey: `${type}:${count.closingId}`,
      params,
      to,
    });
  // ROLE-03: those who may decide it, or the owners when nobody else may.
  const others = (await approvers(count.band === 'owner' ? 'tier2' : 'tier1')).filter(
    (userId) => userId !== till.cashierId && userId !== count.by,
  );
  await raise('approval_requested', others.length > 0 ? others : await approvers('tier2'));
  if (count.band === 'owner') await raise('variance_above_tier2', await approvers('tier1'));
}

/** SHF-12's rule for the till: whoever counted it hears the decision, unless they made it. */
export async function tillDecided(
  notifications: NotificationsService,
  tx: TenantTx,
  till: Till,
  made: {
    id: string;
    decision: 'accept' | 'recount';
    comment: string;
    by: string;
    byName: string | null;
    countedBy: string;
    varianceKobo: bigint;
  },
) {
  await notifications.raise(tx, {
    tenantId: till.tenantId,
    stationId: till.stationId,
    type: 'approval_decided',
    entityType: 'till_session',
    entityId: till.id,
    dedupeKey: `decided:${made.id}`,
    params: {
      ...(await cashier(tx, till)),
      varianceKobo: made.varianceKobo.toString(),
      decision: made.decision === 'accept' ? 'approve' : 'reject',
      ...(made.byName ? { decidedBy: made.byName } : {}),
      comment: made.comment,
    },
    to: made.countedBy === made.by ? [] : [made.countedBy],
  });
}
