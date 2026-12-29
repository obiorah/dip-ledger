import { formatNaira } from './money.js';
import type { NotificationParams, NotificationText, NotificationType } from './notifications.js';

// EXP1-02, BR-APR-04, NOT-05: the words of a notification about an expense (`record: 'expense'`). The body
// names no amount and no person, so it can go in a push message; the detail has them, for the inbox and email.

export function expenseNotificationText(
  type: NotificationType,
  params: NotificationParams,
): NotificationText {
  const at = params.station ? ` at ${params.station}` : '';
  const amount =
    params.amountKobo === undefined ? null : `₦${formatNaira(BigInt(params.amountKobo))}`;
  const what = [
    amount,
    params.category ? `for ${params.category}` : null,
    params.payee ? `paid to ${params.payee}` : null,
  ]
    .filter(Boolean)
    .join(' ');
  const made = params.person
    ? `${params.person} spent ${what || 'money'}.`
    : what
      ? `${what}.`
      : '';
  if (type === 'approval_decided') {
    const rejected = params.decision === 'reject';
    return {
      title: rejected ? 'Expense rejected' : 'Expense approved',
      body: rejected ? `An expense${at} was rejected.` : `An expense${at} was approved.`,
      detail: [
        made,
        params.comment
          ? `${params.decidedBy ? `${params.decidedBy} wrote` : 'Comment'}: ${params.comment}`
          : '',
      ]
        .filter(Boolean)
        .join(' '),
    };
  }
  return {
    title: 'Expense to approve',
    body: `An expense${at} waits for your decision.`,
    detail: made,
  };
}
