import type { Permission } from './permissions.js';
import { formatMeter, formatNaira, formatVolume } from './money.js';
import { expenseNotificationText } from './expense-notifications.js';
import { billingNotificationText } from './billing-notifications.js';
import { tillNotificationText } from './mart-notifications.js';

// NOT-01, NOT-02, NOT-05, SHF-14: what people are told about, on which channels, and in which words.

/** `push` is the Android app and any browser the person turned it on in (NOT-07). */
export const NOTIFICATION_CHANNELS = ['in_app', 'push', 'email'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const NOTIFICATION_TYPES = [
  'approval_requested',
  'approval_decided',
  'variance_above_tier2',
  'meter_anomaly',
  'out_of_service_sale',
  'long_shift',
  'repeated_shortages',
  'tank_low_level',
  'tank_negative_stock',
  'wetstock_variance',
  'delivery_short',
  'dip_missing',
  'device_not_synced',
  'stock_transfer_difference',
  'drum_not_in_stock',
  'stock_low',
  'stock_near_expiry',
  'expense_after_count',
  'trial_ending',
  'plan_payment_failed',
  'plan_read_only',
  'plan_extra_ending',
  'plan_changed',
  'daily_summary',
  'security_notice',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** Who may be told about a station's shifts: its managers and the owners. */
export const SHIFT_ALERTS_TO: Permission = 'shift.variance.approve.tier1';

interface TypeRule {
  name: string;
  /** Channels that are on until the person turns them off. The inbox always is. */
  defaults: readonly NotificationChannel[];
  /** NOT-02: email about an approval the person must give can't be turned off. */
  emailLocked: boolean;
  /** Raised for whoever approves at a station; the others are about the person's own work. */
  forApprovers: boolean;
  /** NOT-04: the inbox can be turned off too, so that someone who wants none gets none. */
  canTurnOff?: boolean;
  /** Told only to people with this permission, whoever they are. */
  needs?: Permission;
}

/** NOT-02, SHF-14: the channels per type (CTO decision, 20 Dec 2026). */
export const NOTIFICATION_RULES: Readonly<Record<NotificationType, TypeRule>> = {
  approval_requested: {
    name: 'Something waits for my approval',
    defaults: ['in_app', 'push', 'email'],
    emailLocked: true,
    forApprovers: true,
  },
  approval_decided: {
    name: 'A variance I asked about was decided',
    defaults: ['in_app', 'push'],
    emailLocked: false,
    forApprovers: false,
  },
  variance_above_tier2: {
    name: 'A variance is so large that the owner must decide',
    defaults: ['in_app', 'push', 'email'],
    emailLocked: false,
    forApprovers: true,
  },
  meter_anomaly: {
    name: 'A meter reading does not follow the last one',
    defaults: ['in_app', 'push'],
    emailLocked: false,
    forApprovers: true,
  },
  out_of_service_sale: {
    name: 'A sale on a pump that is out of service',
    defaults: ['in_app', 'push'],
    emailLocked: false,
    forApprovers: true,
  },
  long_shift: {
    name: 'A shift open longer than 16 hours',
    defaults: ['in_app', 'push'],
    emailLocked: false,
    forApprovers: true,
  },
  repeated_shortages: {
    name: 'An attendant short on 3 of their last 7 shifts',
    defaults: ['in_app', 'push'],
    emailLocked: false,
    forApprovers: true,
  },
  // NOT-03, WET-10, BR-WET-07, WET-02, WET-04 (P1.4). TODO(PRD-GAP): NOT-02 names no channels for these.
  // Default: the inbox and push, like the other shift alerts; email only when the person turns it on.
  tank_low_level: {
    name: 'A tank is below its low level',
    defaults: ['in_app', 'push'],
    emailLocked: false,
    forApprovers: true,
  },
  tank_negative_stock: {
    name: 'A tank’s book stock is below zero',
    defaults: ['in_app', 'push'],
    emailLocked: false,
    forApprovers: true,
  },
  wetstock_variance: {
    name: 'A tank’s day is beyond its tolerance',
    defaults: ['in_app', 'push'],
    emailLocked: false,
    forApprovers: true,
  },
  delivery_short: {
    name: 'A delivery came in short and a claim was opened',
    defaults: ['in_app', 'push'],
    emailLocked: false,
    forApprovers: true,
  },
  dip_missing: {
    name: 'A tank dip is missing',
    defaults: ['in_app', 'push'],
    emailLocked: false,
    forApprovers: false,
  },
  device_not_synced: {
    name: 'A device has not synced for more than 6 hours',
    defaults: ['in_app', 'push'],
    emailLocked: false,
    forApprovers: true,
  },
  stock_transfer_difference: {
    name: 'Shop stock sent between stations arrived short or over',
    defaults: ['in_app', 'push'],
    emailLocked: false,
    forApprovers: true,
  },
  // BR-MRT-03. TODO(PRD-GAP): NOT-02 names no channels for it. Default: the inbox and push.
  drum_not_in_stock: {
    name: 'A drum was opened that the books did not have',
    defaults: ['in_app', 'push'],
    emailLocked: false,
    forApprovers: true,
  },
  // INV-08, INV-09. TODO(PRD-GAP): NOT-02 names no channels for these. Default: the inbox and push.
  stock_low: {
    name: 'Shop items at or below their reorder level (daily)',
    defaults: ['in_app', 'push'],
    emailLocked: false,
    forApprovers: false,
  },
  stock_near_expiry: {
    name: 'Shop batches near their expiry (Mondays)',
    defaults: ['in_app', 'push'],
    emailLocked: false,
    forApprovers: false,
  },
  // EXP1-03 (CTO, 1 Jan 2027): to the station's managers and the owners. Default: the inbox and push.
  expense_after_count: {
    name: 'An expense arrived after a closed count',
    defaults: ['in_app', 'push'],
    emailLocked: false,
    forApprovers: true,
  },
  // BIL-05: by email and in the app. NOT-02 locks only approvals and security, so the email can be turned off.
  trial_ending: {
    name: 'The free trial is ending',
    defaults: ['in_app', 'push', 'email'],
    emailLocked: false,
    forApprovers: false,
    needs: 'subscription.manage',
  },
  plan_payment_failed: {
    name: 'The plan could not be renewed',
    defaults: ['in_app', 'push', 'email'],
    emailLocked: false,
    forApprovers: false,
    needs: 'subscription.manage',
  },
  plan_read_only: {
    name: 'The business became read-only',
    defaults: ['in_app', 'push', 'email'],
    emailLocked: false,
    forApprovers: false,
    needs: 'subscription.manage',
  },
  plan_extra_ending: {
    name: 'Something extra on the plan is ending',
    defaults: ['in_app', 'push', 'email'],
    emailLocked: false,
    forApprovers: false,
    needs: 'subscription.manage',
  },
  // BR-SUB-07, BR-SUB-08: what changes, with its amounts, is on the billing page and in the email about it.
  plan_changed: {
    name: 'Dip Ledger changes your plan',
    defaults: ['in_app', 'push'],
    emailLocked: false,
    forApprovers: false,
    needs: 'subscription.manage',
  },
  // NOT-04: for owners only, who alone hold this permission.
  daily_summary: {
    name: 'The daily summary of your stations',
    defaults: ['in_app', 'push', 'email'],
    emailLocked: false,
    forApprovers: false,
    canTurnOff: true,
    needs: 'company.settings.manage',
  },
  // NOT-02: security notices cannot be turned off for email.
  security_notice: {
    name: 'Security: PINs and approvals',
    defaults: ['in_app', 'push', 'email'],
    emailLocked: true,
    forApprovers: false,
  },
};

export function isNotificationType(value: string): value is NotificationType {
  return (NOTIFICATION_TYPES as readonly string[]).includes(value);
}

export interface ChannelChoice {
  type: string;
  channel: string;
  enabled: boolean;
}

/** NOT-02: the person's own choices over the type's defaults. A locked channel stays on. */
export function channelsFor(
  type: NotificationType,
  choices: readonly ChannelChoice[],
): NotificationChannel[] {
  return NOTIFICATION_CHANNELS.filter((channel) => {
    if (channelLocked(type, channel)) return true;
    const own = choices.find((choice) => choice.type === type && choice.channel === channel);
    return own ? own.enabled : NOTIFICATION_RULES[type].defaults.includes(channel);
  });
}

/** NOT-02: the inbox is always on (but for the daily summary), and so is the email of an approval or a security notice. */
export function channelLocked(type: NotificationType, channel: NotificationChannel): boolean {
  const rule = NOTIFICATION_RULES[type];
  return channel === 'in_app' ? !rule.canTurnOff : channel === 'email' && rule.emailLocked;
}

/** What a notification is about. Amounts are kobo as text; everything is optional and only adds detail. */
export interface NotificationParams {
  /** BIL-05: a day as people read it, how many days are left, and why a charge failed. */
  onDay?: string;
  daysLeft?: string;
  failure?: string;
  /** ADM-11: what the override gives. */
  extra?: string;
  /** BR-SUB-07, BR-SUB-08: the plan that changes, or the add-on. */
  plan?: string;
  addon?: string;
  station?: string;
  /** Whose shift it is. */
  person?: string;
  varianceKobo?: string;
  /** 'reverse' only of an approved expense (EXP1-03). */
  decision?: 'approve' | 'reject' | 'reverse';
  decidedBy?: string;
  comment?: string;
  nozzle?: string;
  meter?: string;
  previousMeter?: string;
  /** DEV-09: the approval is for a record a device sent, which the server holds. `person` made it. */
  record?:
    | 'pin_denied'
    | 'pin_reset'
    | 'held'
    | 'till'
    | 'goods_receipt'
    | 'stock_count'
    | 'stock_write_off'
    | 'expense';
  /** P1.4: the tank, its product and the trading day an alert is about. */
  tank?: string;
  product?: string;
  tradingDay?: string;
  /** Thousandths of the product's unit, as text. */
  stockMilli?: string;
  varianceMilli?: string;
  /** Basis points of what was dispensed. */
  varianceBp?: string;
  toleranceBp?: string;
  shortMilli?: string;
  unit?: string;
  waybill?: string;
  /** WET-02: which dip of the day is missing, and on which tanks. */
  dip?: 'opening' | 'closing';
  tanks?: string;
  device?: string;
  /** EXP1-02: an expense's amount (kobo as text), category and payee, for the detail only. */
  amountKobo?: string;
  category?: string;
  payee?: string;
  /** INV-10: the items of a transfer that arrived short or over, with their differences, as text. */
  items?: string;
  /** INV-08, INV-09: how many items or batches a digest lists. */
  count?: string;
  /** NOT-04: the day in words, 'yes' for a day that is over, and the business's figures in one line. */
  dayText?: string;
  whole?: 'yes';
  figures?: string;
}

/** "2.5%" from basis points, as text; at most 2 decimals. */
function percentOf(bp: string): string {
  const value = BigInt(bp);
  const sign = value < 0n ? '-' : '';
  const abs = value < 0n ? -value : value;
  const cents = (abs % 100n).toString().padStart(2, '0').replace(/0+$/, '');
  return `${sign}${abs / 100n}${cents ? `.${cents}` : ''}%`;
}

export interface NotificationText {
  title: string;
  /** NOT-05: no amounts and no names of people, so it can go in a push message. */
  body: string;
  /** The rest, for the inbox and email. Empty when there is nothing to add. */
  detail: string;
}

export function notificationText(
  type: NotificationType,
  params: NotificationParams,
): NotificationText {
  if (params.record === 'till') return tillNotificationText(type, params);
  if (params.record === 'expense') return expenseNotificationText(type, params);
  const at = params.station ? ` at ${params.station}` : '';
  // INV-04: goods received above their order wait on the premises for a decision.
  if (params.record === 'goods_receipt' && type === 'approval_requested')
    return {
      title: 'Goods received to approve',
      body: `Goods received${at} are more than was ordered and wait for your decision.`,
      detail: params.person ? `${params.person} received them.` : '',
    };
  if (params.record === 'goods_receipt' && type === 'approval_decided')
    return {
      title:
        params.decision === 'reject' ? 'Goods received were rejected' : 'Goods received approved',
      body:
        params.decision === 'reject'
          ? `Goods received${at} were rejected and go back to the supplier.`
          : `Goods received${at} were approved and are now in stock.`,
      detail: params.comment
        ? `${params.decidedBy ? `${params.decidedBy} wrote` : 'Comment'}: ${params.comment}`
        : '',
    };
  // INV-06: a count whose differences are worth more than the limit waits for a decision.
  if (params.record === 'stock_count' && type === 'approval_requested')
    return {
      title: 'Stock count to approve',
      body: `A stock count${at} has differences above the limit and waits for your decision.`,
      detail: params.person ? `${params.person} submitted it.` : '',
    };
  if (params.record === 'stock_count' && type === 'approval_decided')
    return {
      title: params.decision === 'reject' ? 'Stock count rejected' : 'Stock count approved',
      body:
        params.decision === 'reject'
          ? `A stock count${at} was rejected: stock stays as it was.`
          : `A stock count${at} was approved and its differences are in stock.`,
      detail: params.comment
        ? `${params.decidedBy ? `${params.decidedBy} wrote` : 'Comment'}: ${params.comment}`
        : '',
    };
  // INV-07: a write-off above the limit, or for theft or a missing cost, waits for a decision.
  if (params.record === 'stock_write_off' && type === 'approval_requested')
    return {
      title: 'Write-off to approve',
      body: `A stock write-off${at} waits for your decision.`,
      detail: params.person ? `${params.person} asked for it.` : '',
    };
  if (params.record === 'stock_write_off' && type === 'approval_decided')
    return {
      title: params.decision === 'reject' ? 'Write-off rejected' : 'Write-off approved',
      body:
        params.decision === 'reject'
          ? `A stock write-off${at} was rejected: stock stays as it was.`
          : `A stock write-off${at} was approved and taken off stock.`,
      detail: params.comment
        ? `${params.decidedBy ? `${params.decidedBy} wrote` : 'Comment'}: ${params.comment}`
        : '',
    };
  const whose = params.person ? `${params.person}’s shift` : 'The shift';
  const variance = params.varianceKobo === undefined ? null : BigInt(params.varianceKobo);
  const varianceDetail =
    variance === null
      ? ''
      : `${whose} is ${variance < 0n ? 'short' : 'over'} by ₦${formatNaira(variance < 0n ? -variance : variance)}.`;
  switch (type) {
    case 'approval_requested':
      if (params.record === 'held')
        return {
          title: 'Held record to approve',
          body: `A record from a device${at} waits for your decision.`,
          detail: params.person ? `${params.person} made it.` : '',
        };
      return {
        title: 'Cash variance to approve',
        body: `A closed shift${at} waits for your decision.`,
        detail: varianceDetail,
      };
    case 'variance_above_tier2':
      return {
        title: 'Large cash variance',
        body: `A closed shift${at} has a variance only the owner can decide.`,
        detail: varianceDetail,
      };
    case 'approval_decided':
      return {
        title:
          params.decision === 'reject' ? 'Cash sent back for a recount' : 'Cash variance accepted',
        body:
          params.decision === 'reject'
            ? `The cash of a shift${at} must be counted again.`
            : `The variance of a shift${at} was accepted and the shift is closed.`,
        detail: [
          varianceDetail,
          params.comment
            ? `${params.decidedBy ? `${params.decidedBy} wrote` : 'Comment'}: ${params.comment}`
            : '',
        ]
          .filter(Boolean)
          .join(' '),
      };
    case 'meter_anomaly':
      return {
        title: 'Opening meter does not match',
        body: `A shift${at} opened with a meter that differs from the last closing.`,
        detail:
          params.nozzle && params.meter && params.previousMeter
            ? `${params.nozzle} opened at ${formatMeter(params.meter)}; its last reading was ${formatMeter(params.previousMeter)}.`
            : '',
      };
    case 'out_of_service_sale':
      return {
        title: 'Sale on an out-of-service pump',
        body: `A sale${at} was recorded on a pump that is out of service.`,
        detail: params.nozzle ? `It was on ${params.nozzle}.` : '',
      };
    case 'long_shift':
      return {
        title: 'Shift open over 16 hours',
        body: `A shift${at} has been open for more than 16 hours.`,
        detail: params.person ? `It is ${params.person}’s shift.` : '',
      };
    case 'repeated_shortages':
      return {
        title: 'Repeated shortages',
        body: `An attendant${at} was short on 3 or more of their last 7 shifts.`,
        detail: params.person ? `It is ${params.person}.` : '',
      };
    case 'tank_low_level':
      return {
        title: 'Tank below low level',
        body: `A tank${at} is below its low-level alert.`,
        detail:
          params.tank && params.stockMilli
            ? `${params.tank} holds about ${formatVolume(BigInt(params.stockMilli))} ${params.unit ?? 'L'} by the books.`
            : '',
      };
    case 'tank_negative_stock':
      return {
        title: 'Tank stock below zero',
        body: `A tank${at} shows less than nothing in the books.`,
        detail:
          params.tank && params.stockMilli
            ? `${params.tank} is at ${formatVolume(BigInt(params.stockMilli))} ${params.unit ?? 'L'} by the books. Check that its deliveries and dips were all recorded.`
            : '',
      };
    case 'wetstock_variance': {
      const variance = params.varianceMilli === undefined ? null : BigInt(params.varianceMilli);
      return {
        title: 'Tank variance beyond tolerance',
        body: `A tank${at} is beyond its tolerance for a trading day.`,
        detail:
          params.tank && variance !== null
            ? `${params.tank}${params.tradingDay ? ` on ${params.tradingDay}` : ''}: ${variance < 0n ? 'loss' : 'gain'} of ${formatVolume(variance < 0n ? -variance : variance)} ${params.unit ?? 'L'}${params.varianceBp && params.toleranceBp ? ` (${percentOf(params.varianceBp)}; the limit is ${percentOf(params.toleranceBp)})` : ''}.`
            : '',
      };
    }
    case 'delivery_short':
      return {
        title: 'Short delivery claim',
        body: `A delivery${at} came in short and a claim was opened.`,
        detail: params.shortMilli
          ? `${params.waybill ? `Waybill ${params.waybill}: ` : ''}${formatVolume(BigInt(params.shortMilli))} ${params.unit ?? 'L'} short.`
          : '',
      };
    case 'dip_missing':
      return {
        title: params.dip === 'closing' ? 'Closing dip missing' : 'Opening dip missing',
        body:
          params.dip === 'closing'
            ? `A tank${at} has no closing dip yet, and the trading day ends in 30 minutes.`
            : `A tank${at} has no opening dip yet for today.`,
        detail: params.tanks ? `Not dipped yet: ${params.tanks}.` : '',
      };
    case 'device_not_synced':
      return {
        title: 'Device not synced',
        body: `A device${at} has not synced for more than 6 hours.`,
        detail: params.device ? `It is ${params.device}.` : '',
      };
    // INV-10: both stations' managers hear when what arrived differs from what was sent.
    case 'stock_transfer_difference':
      return {
        title: 'Transfer arrived with differences',
        body: `Shop stock sent${at} did not arrive as it was sent.`,
        detail: params.items ? `Different: ${params.items}.` : '',
      };
    // BR-MRT-03: stock below zero is never silent when a drum is opened.
    case 'drum_not_in_stock':
      return {
        title: 'Drum opened that was not in stock',
        body: `A drum was opened${at} and its stock is now below zero.`,
        detail: params.items
          ? `${params.items}. Record the goods received, or count the item.`
          : 'Record the goods received, or count the item.',
      };
    case 'stock_low':
      return {
        title: 'Shop items to reorder',
        body: `${params.count ?? 'Some'} shop item(s)${at} are at or below their reorder level.`,
        detail: params.items ? `Low: ${params.items}.` : '',
      };
    case 'stock_near_expiry':
      return {
        title: 'Shop stock near expiry',
        body: `${params.count ?? 'Some'} batch(es) of shop stock${at} expire soon or have expired.`,
        detail: params.items ? `Near expiry: ${params.items}.` : '',
      };
    // EXP1-03 (CTO, 1 Jan 2027): it is always about an expense.
    case 'expense_after_count':
      return expenseNotificationText(type, params);
    case 'trial_ending':
    case 'plan_payment_failed':
    case 'plan_read_only':
    case 'plan_extra_ending':
    case 'plan_changed':
      return billingNotificationText(type, params);
    // NOT-04, NOT-05: no figure in the title or the body, which go in a push message.
    case 'daily_summary':
      return {
        title: `Daily summary, ${params.dayText ?? params.tradingDay ?? ''}`,
        body: params.whole
          ? 'The figures of the whole day at your stations are ready.'
          : 'The figures of your stations so far today are ready.',
        detail: params.figures ?? '',
      };
    case 'security_notice':
      if (params.record === 'pin_reset')
        return {
          title: 'Your PIN was reset',
          body: 'Somebody set a temporary PIN for you. You choose your own at the next sign-in. If you did not ask for it, tell the owner.',
          detail: params.person ? `It was ${params.person}.` : '',
        };
      return {
        title: 'A manager did not approve this',
        body: `A manager says that an approval with their PIN${at} was not theirs.`,
        detail: [
          params.person ? `It is ${params.person}.` : '',
          params.items && params.amountKobo
            ? `${params.items}, ₦${formatNaira(BigInt(params.amountKobo))}.`
            : '',
        ]
          .filter(Boolean)
          .join(' '),
      };
  }
}

/**
 * NOT-06: the approval types, whose push message, when it fails for good, goes by email instead. The inbox
 * always has every notification.
 */
export const PUSH_FALLS_BACK_TO_EMAIL: readonly NotificationType[] = [
  'approval_requested',
  'variance_above_tier2',
];
