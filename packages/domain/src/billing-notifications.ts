import type { NotificationParams, NotificationText } from './notifications.js';

const READ_ONLY =
  'Then no new shifts, tills, orders or price changes can be made. What is open can close, reports work, and your records are kept.';

/** BIL-05, BR-SUB-02: the words about the business's own plan. They name no amount (NOT-05). */
export function billingNotificationText(
  type: 'trial_ending' | 'plan_payment_failed' | 'plan_read_only' | 'plan_extra_ending',
  { onDay = 'its last day', daysLeft, failure, extra }: NotificationParams,
): NotificationText {
  const days = daysLeft === '1' ? '1 day' : `${daysLeft ?? 'a few'} days`;
  if (type === 'plan_extra_ending')
    return {
      title: 'Something extra on your plan is ending',
      body: `${extra ?? 'Something extra'} on your Dip Ledger plan ends on ${onDay}.`,
      detail:
        'After that your plan’s own features and limits apply. Nothing is deleted: what is above a limit stays, but no more can be added.',
    };
  if (type === 'trial_ending')
    return {
      title: `Your free trial ends in ${days}`,
      body: `Your Dip Ledger trial ends on ${onDay}. Choose a plan to go on working.`,
      detail: READ_ONLY,
    };
  if (type === 'plan_payment_failed')
    return {
      title: 'Your plan is not paid',
      body: `Your Dip Ledger plan was not renewed. Pay before ${onDay} to go on working.`,
      detail: `${failure ? `The bank answered: ${failure}. ` : ''}You have ${days} left. ${READ_ONLY}`,
    };
  return {
    title: 'Your business is read-only',
    body: 'New shifts, tills, orders and price changes are stopped. Pay for a plan to start them again.',
    detail:
      'What is open can close, reports work, and your records are kept. Everything works again within a minute of your payment.',
  };
}
