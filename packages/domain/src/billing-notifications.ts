import type { NotificationParams, NotificationText } from './notifications.js';

const READ_ONLY =
  'Then no new shifts, tills, orders or price changes can be made. What is open can close, reports work, and your records are kept.';

/** BIL-05, BR-SUB-02: the words about the business's own plan. They name no amount (NOT-05). */
export function billingNotificationText(
  type:
    | 'trial_ending'
    | 'plan_payment_failed'
    | 'plan_read_only'
    | 'plan_extra_ending'
    | 'plan_changed',
  { onDay, daysLeft, failure, extra, plan = 'Dip Ledger', addon }: NotificationParams,
): NotificationText {
  if (type === 'plan_changed' && addon)
    return onDay
      ? {
          title: `Your ${addon} add-on changes on ${onDay}`,
          body: `Your ${addon} add-on changes on ${onDay}. Until then it stays as it is.`,
          detail: 'See what changes under Plan and billing.',
        }
      : {
          title: `Your ${addon} add-on now gives more`,
          body: `We improved your ${addon} add-on. It counts from now and costs you nothing extra.`,
          detail: 'See what it includes under Plan and billing.',
        };
  if (type === 'plan_changed')
    return onDay
      ? {
          title: `Your plan changes on ${onDay}`,
          body: `Your ${plan} plan changes on ${onDay}. Until then it stays as it is.`,
          detail: 'See what changes, and the other plans, under Plan and billing.',
        }
      : {
          title: 'Your plan now gives more',
          body: `We improved your ${plan} plan. It counts from now and costs you nothing extra.`,
          detail: 'See what your plan includes under Plan and billing.',
        };
  const until = onDay ?? 'its last day';
  const days = daysLeft === '1' ? '1 day' : `${daysLeft ?? 'a few'} days`;
  if (type === 'plan_extra_ending')
    return {
      title: 'Something extra on your plan is ending',
      body: `${extra ?? 'Something extra'} on your Dip Ledger plan ends on ${until}.`,
      detail:
        'After that your plan’s own features and limits apply. Nothing is deleted: what is above a limit stays, but no more can be added.',
    };
  if (type === 'trial_ending')
    return {
      title: `Your free trial ends in ${days}`,
      body: `Your Dip Ledger trial ends on ${until}. Choose a plan to go on working.`,
      detail: READ_ONLY,
    };
  if (type === 'plan_payment_failed')
    return {
      title: 'Your plan is not paid',
      body: `Your Dip Ledger plan was not renewed. Pay before ${until} to go on working.`,
      detail: `${failure ? `The bank answered: ${failure}. ` : ''}You have ${days} left. ${READ_ONLY}`,
    };
  return {
    title: 'Your business is read-only',
    body: 'New shifts, tills, orders and price changes are stopped. Pay for a plan to start them again.',
    detail:
      'What is open can close, reports work, and your records are kept. Everything works again within a minute of your payment.',
  };
}
