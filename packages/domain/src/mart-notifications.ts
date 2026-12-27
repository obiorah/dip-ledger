import { formatNaira } from './money.js';
import type { NotificationParams, NotificationText, NotificationType } from './notifications.js';

// POS-11, NOT-03, NOT-05: the words of a notification about a till's cash difference (`record: 'till'`). The
// body names no amount and no person, so it can go in a push message.

export function tillNotificationText(
  type: NotificationType,
  params: NotificationParams,
): NotificationText {
  const at = params.station ? ` at ${params.station}` : '';
  const whose = params.person ? `${params.person}’s till` : 'The till';
  const variance = params.varianceKobo === undefined ? null : BigInt(params.varianceKobo);
  const varianceDetail =
    variance === null
      ? ''
      : `${whose} is ${variance < 0n ? 'short' : 'over'} by ₦${formatNaira(variance < 0n ? -variance : variance)}.`;
  switch (type) {
    case 'approval_requested':
      return {
        title: 'Till difference to approve',
        body: `A counted till${at} waits for your decision.`,
        detail: varianceDetail,
      };
    case 'variance_above_tier2':
      return {
        title: 'Large till difference',
        body: `A counted till${at} has a difference only the owner can decide.`,
        detail: varianceDetail,
      };
    case 'approval_decided':
      return {
        title:
          params.decision === 'reject'
            ? 'Till sent back for a recount'
            : 'Till difference accepted',
        body:
          params.decision === 'reject'
            ? `The cash of a till${at} must be counted again.`
            : `The difference of a till${at} was accepted and the till is closed.`,
        detail: [
          varianceDetail,
          params.comment
            ? `${params.decidedBy ? `${params.decidedBy} wrote` : 'Comment'}: ${params.comment}`
            : '',
        ]
          .filter(Boolean)
          .join(' '),
      };
    default:
      // A till raises only the three above.
      return { title: 'Till', body: `About a till${at}.`, detail: '' };
  }
}
