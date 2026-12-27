import type { Permission } from './permissions.js';
import { formatMeter, formatNaira } from './money.js';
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

/** NOT-02: the inbox is always on, and so is the email about an approval to give. */
export function channelLocked(type: NotificationType, channel: NotificationChannel): boolean {
  return channel === 'in_app' || (channel === 'email' && NOTIFICATION_RULES[type].emailLocked);
}

/** What a notification is about. Amounts are kobo as text; everything is optional and only adds detail. */
export interface NotificationParams {
  station?: string;
  /** Whose shift it is. */
  person?: string;
  varianceKobo?: string;
  decision?: 'approve' | 'reject';
  decidedBy?: string;
  comment?: string;
  nozzle?: string;
  meter?: string;
  previousMeter?: string;
  /** DEV-09: the approval is for a record a device sent, which the server holds. `person` made it. */
  record?: 'held' | 'till';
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
  const at = params.station ? ` at ${params.station}` : '';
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
  }
}
