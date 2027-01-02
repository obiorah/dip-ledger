// RPT-01, NOT-01 (web redesign part A, README section 7): what needs the person now, for Needs you on Home
// and at the top of the notifications panel. Pure: the page loads the data and passes it in.
import type { CardAmounts, NotificationItem, Overview, ShiftApproval } from '@dip-ledger/contracts';
import { formatVolume, isLateSync } from '@dip-ledger/domain';
import type { Device, Me } from '../lib/api';
import { can, type IconName } from '../lib/session';
import { formatClock } from '../lib/time';
import { pumpText, rowOfApproval, wholeNaira } from './shift-panel';

export type NeedKind = 'decide' | 'meter' | 'card' | 'sync';

export interface Need {
  key: string;
  kind: NeedKind;
  icon: IconName;
  title: string;
  text: string;
  action: 'Review' | 'Check' | 'See devices';
  /** Opens the shift panel for this shift. */
  shiftId?: string;
  /** Or goes to this page. */
  href?: string;
  /** BR-SHF-03: the unread notifications "Mark as seen" marks read. */
  notificationIds?: string[];
  /** When it happened: Needs you lists the oldest first. */
  at: string;
}

/** What Needs you is built from. Each part is empty when the person may not see it. */
export interface NeedsData {
  approvals: ShiftApproval[];
  overview: Overview | null;
  devices: Device[];
}

/** Home shows this many; "See all" opens the notifications panel with the rest. */
export const NEEDS_ON_HOME = 5;

const shortDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
});

/** "9:58 am" today in Lagos, "19 Dec, 9:58 am" on another day. */
export function whenText(at: string, now: Date): string {
  const then = new Date(at);
  const time = formatClock(then);
  return shortDate.format(then) === shortDate.format(now)
    ? time
    : `${shortDate.format(then)}, ${time}`;
}

const possessive = (name: string) => `${name}’s`;

/**
 * README section 7, Needs you: a count to decide (Review), a meter that does not follow the last one until it
 * is marked seen (Check), a card terminal more than ₦500 off (Check) and a station not synced for six hours
 * (See devices). Oldest first.
 */
export function needsOf(
  me: Me,
  data: NeedsData,
  inbox: readonly NotificationItem[],
  now: Date,
  several: boolean,
): Need[] {
  const needs: Need[] = [];

  // SHF-11, SHF-12: a count the person may decide now. A shift sent back waits for its recount instead.
  for (const approval of data.approvals) {
    const last = approval.declarations.at(-1);
    if (!approval.canDecide || !last || last.decision) continue;
    needs.push({
      key: `decide:${approval.shiftId}`,
      kind: 'decide',
      icon: 'cash',
      title: decideTitle(approval),
      text: decideText(approval, now, several),
      action: 'Review',
      shiftId: approval.shiftId,
      at: approval.closedAt,
    });
  }

  // BR-SHF-03, SHF-14: CTO answer of 25 Dec 2026, it stays until the person marks it seen.
  // TODO(PRD-GAP): SHF-14 does not say how long a meter mismatch stays under Needs you. Meanwhile: until the
  // person marks its notification seen (read), here or in the inbox.
  for (const item of inbox) {
    if (item.type !== 'meter_anomaly' || item.readAt) continue;
    needs.push({
      key: `meter:${item.id}`,
      kind: 'meter',
      icon: 'gauge',
      title: meterTitle(item),
      text: `${item.detail || item.body} ${whenText(item.createdAt, now)}.`,
      action: 'Check',
      shiftId: item.entityId,
      notificationIds: [item.id],
      at: item.createdAt,
    });
  }

  // BR-SHF-09: the card terminals of the day, and of a shift, more than ₦500 from the card sales.
  const overview = data.overview;
  if (overview) {
    const reports = (stationId: string, hash = '') =>
      `/shift-reports?station=${stationId}&day=${overview.tradingDay}${hash}`;
    for (const station of overview.stations) {
      if (station.cardAlertKobo === null) continue;
      needs.push({
        key: `card:${station.stationId}`,
        kind: 'card',
        icon: 'card',
        title: cardTitle(station.cardAlertKobo, several ? station.name : null),
        text: cardText(station.cardAmounts),
        action: 'Check',
        href: reports(station.stationId),
        at: `${overview.tradingDay}T00:00:00Z`,
      });
    }
    for (const shift of overview.shifts) {
      if (shift.cardAlertKobo === null) continue;
      needs.push({
        key: `card:${shift.shiftId}`,
        kind: 'card',
        icon: 'card',
        title: cardTitle(shift.cardAlertKobo, null),
        text: `${cardText(shift.cardAmounts)} ${possessive(shift.attendantName ?? 'The attendant')} shift, ${pumpText(shift, several)}.`.trim(),
        action: 'Check',
        href: reports(shift.stationId, `#shift-${shift.shiftId}`),
        at: shift.closedAt ?? shift.openedAt,
      });
    }
    // PRD-GAPS No. 112: the same for a shop till on terminals of its own.
    for (const till of overview.tillAlerts ?? []) {
      needs.push({
        key: `card:${till.tillId}`,
        kind: 'card',
        icon: 'card',
        title: cardTitle(till.cardAlertKobo, several ? till.stationName : null),
        text: `${cardText(till.cardAmounts)} ${possessive(till.cashierName ?? 'The cashier')} shop till.`.trim(),
        action: 'Check',
        href: `/mart?${new URLSearchParams({ station: till.stationId, day: till.tradingDay, till: till.tillId }).toString()}`,
        at: till.openedAt,
      });
    }
  }

  // RPT-01: a station none of whose devices has synced for six hours.
  if (can(me, 'device.register')) {
    const latest = new Map<string, { name: string; at: string | null }>();
    for (const device of data.devices) {
      if (device.revokedAt) continue;
      // As the overview does: the latest sync of the station's devices that are not revoked.
      const before = latest.get(device.stationId)?.at ?? null;
      const at =
        !before || (device.lastSyncedAt && device.lastSyncedAt > before)
          ? device.lastSyncedAt
          : before;
      latest.set(device.stationId, { name: device.stationName, at });
    }
    for (const [stationId, { name, at }] of latest) {
      if (!at || !isLateSync(new Date(at), now)) continue;
      needs.push({
        key: `sync:${stationId}`,
        kind: 'sync',
        icon: 'sync',
        title: `${name} has not synced since ${whenText(at, now)}`,
        text: 'Its figures are incomplete. Ask the station to connect its phone.',
        action: 'See devices',
        href: '/devices',
        at,
      });
    }
  }

  return needs.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/** SHF-11: "Approve Musa Ibrahim’s shortage of ₦6,500", from the count waiting for a decision. */
export function decideTitle(approval: ShiftApproval): string {
  const last = approval.declarations.at(-1);
  const variance = last ? BigInt(last.varianceKobo) : 0n;
  const size = wholeNaira((variance < 0n ? -variance : variance).toString());
  return `Approve ${possessive(approval.attendantName ?? 'the attendant')} ${
    variance < 0n ? 'shortage' : 'excess'
  } of ₦${size}`;
}

/** "Pump 1, closed 2:04 pm." */
export function decideText(approval: ShiftApproval, now: Date, several: boolean): string {
  return `${pumpText(rowOfApproval(approval), several)}, closed ${whenText(approval.closedAt, now)}.`;
}

/** BR-SHF-03: "Pump 1 A opened 12.5 L above its last closing meter". */
export function meterTitle(item: NotificationItem): string {
  const gap = item.meterGapMl === null ? null : BigInt(item.meterGapMl);
  const nozzle = item.meterNozzle ?? 'A nozzle';
  return gap === null || gap === 0n
    ? `${nozzle} opened at another reading than its last closing meter`
    : `${nozzle} opened ${formatVolume(gap < 0n ? -gap : gap)} L ${
        gap > 0n ? 'above' : 'below'
      } its last closing meter`;
}

/** BR-SHF-09: both sides of the check, "Terminal ₦558,000, recorded ₦570,000." */
function cardText(amounts: CardAmounts | null): string {
  return amounts
    ? `Terminal ₦${wholeNaira(amounts.terminalKobo)}, recorded ₦${wholeNaira(amounts.recordedKobo)}.`
    : '';
}

function cardTitle(differenceKobo: string, station: string | null): string {
  const difference = BigInt(differenceKobo);
  const size = wholeNaira((difference < 0n ? -difference : difference).toString());
  return `${station ? `${station} card terminal` : 'Card terminal'} is ₦${size} ${
    difference < 0n ? 'below' : 'above'
  } recorded card sales`;
}

/** "2 things to do", "1 thing to do", "All done". */
export function needText(count: number): string {
  return count === 0 ? 'All done' : `${count} ${count === 1 ? 'thing' : 'things'} to do`;
}

/** README section 7: empty, Needs you says this (the CTO's wording, not the mockup's). */
export const NOTHING_NEEDS_YOU = 'Nothing needs you now.';

/** The notifications Needs you already shows, so For information does not list them again. */
export function coveredByNeeds(item: NotificationItem, needs: readonly Need[]): boolean {
  if (item.type === 'meter_anomaly' && !item.readAt) return true;
  const decide =
    item.type === 'approval_requested' || item.type === 'variance_above_tier2'
      ? needs.some((need) => need.kind === 'decide' && need.shiftId === item.entityId)
      : false;
  return decide;
}

/** NOT-01, the notifications panel: the latest others, at most ten. */
export function forInformation(
  inbox: readonly NotificationItem[],
  needs: readonly Need[],
): NotificationItem[] {
  return inbox.filter((item) => !coveredByNeeds(item, needs)).slice(0, 10);
}

/** BR-SHF-03: the person's unread notifications of a meter mismatch on a shift, for "Mark as seen". */
export function unseenOf(inbox: readonly NotificationItem[], shiftId: string): string[] {
  return inbox
    .filter(
      (item) =>
        item.type === 'meter_anomaly' &&
        !item.readAt &&
        item.entityType === 'shift' &&
        item.entityId === shiftId,
    )
    .map((item) => item.id);
}
