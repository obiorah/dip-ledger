import type { InboxItem } from './notifications';
import { dayCard, shiftCard, shopTillCards, type ReportState, type TerminalState } from './reports';
import type { ShopTill } from '../till/shop-tills';
import { varianceStep, type ShiftState } from './shifts';

// NFR-16 (station redesign, Home): what waits for this person, in the order it must be done. Meters due at a
// price change come first and are drawn by the screen itself (they block a closing); this list is the rest.

export type NeedItem =
  /** SHF-12: a manager's recount of a shift that was sent back. */
  | { kind: 'recount'; shift: ShiftState }
  /** SHF-11, BR-SHF-08: a cash difference this person may decide. */
  | { kind: 'decide'; shift: ShiftState }
  /** DEV-09: changes the server refused or holds. */
  | { kind: 'refused'; count: number }
  /** BR-SHF-03, NOT-01: an opening meter that did not match, still unread. */
  | { kind: 'meter'; alert: InboxItem }
  /** BR-SHF-09: a card terminal's total over the limit today; `shiftId` null for the day's terminals. */
  | { kind: 'card'; differenceKobo: bigint; shiftId: string | null; name: string | null }
  /** PRD-GAPS No. 112: the same for a shop till's own terminals. */
  | { kind: 'tillCard'; differenceKobo: bigint; tillId: string; name: string | null };

export function needsYou({
  userId,
  manages,
  isOwner,
  shifts,
  attention,
  inbox,
  reports,
  terminals,
  shopTills = [],
  today,
}: {
  userId: string;
  /** Sees every shift of the station and decides differences (a station manager or owner). */
  manages: boolean;
  /** May decide a difference above the manager's limit (BR-SHF-08). */
  isOwner: boolean;
  shifts: readonly ShiftState[];
  /** How many of this device's changes were refused. */
  attention: number;
  /** This person's own notifications. */
  inbox: readonly InboxItem[];
  reports: readonly ReportState[];
  terminals: readonly TerminalState[];
  shopTills?: readonly ShopTill[];
  today: string;
}): NeedItem[] {
  const items: NeedItem[] = [];
  const waiting = manages ? shifts.filter((shift) => shift.status === 'pending_approval') : [];
  const steps = waiting.map((shift) => ({ shift, step: varianceStep(shift, userId, isOwner) }));
  // The server refuses an attendant's recount (SHF-12): only managers and owners see one.
  for (const { shift, step } of steps)
    if (step === 'recount') items.push({ kind: 'recount', shift });
  for (const { shift, step } of steps) if (step === 'decide') items.push({ kind: 'decide', shift });
  if (attention > 0) items.push({ kind: 'refused', count: attention });
  for (const alert of inbox)
    if (alert.type === 'meter_anomaly' && !alert.read) items.push({ kind: 'meter', alert });
  if (manages) {
    const day = dayCard(today, reports, terminals, shopTills);
    if (day.alert && day.differenceKobo !== null)
      items.push({ kind: 'card', differenceKobo: day.differenceKobo, shiftId: null, name: null });
    for (const report of reports) {
      if (report.tradingDay !== today) continue;
      const card = shiftCard(report, terminals, shopTills);
      if (card.alert && card.basis === 'shift' && card.differenceKobo !== null)
        items.push({
          kind: 'card',
          differenceKobo: card.differenceKobo,
          shiftId: report.shiftId,
          name: report.attendantName,
        });
    }
    for (const { till, card } of shopTillCards(today, reports, terminals, shopTills)) {
      if (!card.alert || card.differenceKobo === null) continue;
      items.push({
        kind: 'tillCard',
        differenceKobo: card.differenceKobo,
        tillId: till.tillId,
        name: till.cashierName,
      });
    }
  }
  return items;
}
