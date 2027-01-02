import {
  dayCards,
  standingTerminalTotals,
  terminalChanges,
  tradingDayOf,
  type CardCheck,
  type PriceRecord,
  type TerminalTotal,
} from '@dip-ledger/domain';
import type { ShopTakings } from '../till/shop-takings';
import type { ShopTill } from '../till/shop-tills';
import type { CardCheckItem, ShiftDay, ShiftDeclarationItem } from '@dip-ledger/contracts';
import {
  closingTotals,
  type ClosingRow,
  type CountState,
  type KnownShift,
  type NozzleState,
} from './shifts';
import { syncedTime } from './station-setup';

// SHF-13, SHF-15: a shift's report from what this device has: the server's figures once they are here, and
// until then the same formula over what was typed. Pure, so it is tested without native SQLite.

export interface ReportNozzle {
  nozzleId: string;
  /** "Pump 1 A" */
  label: string;
  productName: string;
  unit: string;
  openingMeter: string;
  closingMeter: string;
  testedMilli: bigint;
  soldMilli: bigint;
  valueKobo: bigint;
  /** One per price; `estimated` when the meter at the change was entered late (BR-SHF-05). */
  prices: { priceKobo: bigint; soldMilli: bigint; valueKobo: bigint; estimated: boolean }[];
}

/** A shift that has closed, or waits for its variance to be accepted. */
export interface ReportState {
  shiftId: string;
  attendantName: string | null;
  /** SHF-15: the worker's role at this station when the shift opened, such as `station_manager`. */
  attendantRole: string | null;
  status: 'pending_approval' | 'closed' | 'reopened';
  /** SHF-17: above 1 when an owner has corrected it. */
  version: number;
  tradingDay: string;
  openedAt: Date;
  closedAt: Date;
  latePriceReading: boolean;
  nozzles: ReportNozzle[];
  /** Oldest first; the last one counts. Never empty. */
  counts: CountState[];
  /** POS-12: what its forecourt shop sales took; its card sales are in the terminal comparison. */
  shop?: ShopTakings;
}

/** SHF-13: an entry of a card terminal's end-of-day total. */
export interface TerminalState extends TerminalTotal {
  /** Null for a terminal that served the whole station that day. */
  shiftId: string | null;
  tradingDay: string;
  /** ADR 0038, on a total that replaced another: who, why, and whether it reached the server after its day. */
  byName?: string | null;
  reason?: string | null;
  late?: boolean;
  /** On a report's standing total: each change of it, oldest first. */
  changes?: TerminalChangeShown[];
}

/** ADR 0038: a total that replaced an earlier one, as a report shows it. */
export interface TerminalChangeShown {
  beforeKobo: bigint;
  totalKobo: bigint;
  at: Date;
  byName: string | null;
  reason: string | null;
  late: boolean;
}

/** ADR 0038: the standing totals of these entries, each with its changes. */
function standingWithChanges(entries: readonly TerminalState[]): TerminalState[] {
  return standingTerminalTotals(entries).map((standing) => ({
    ...standing,
    changes: terminalChanges(entries, standing.label).map(({ before, entry }) => ({
      beforeKobo: before.totalKobo,
      totalKobo: entry.totalKobo,
      at: entry.enteredAt,
      byName: entry.byName ?? null,
      reason: entry.reason ?? null,
      late: entry.late ?? false,
    })),
  }));
}

/** The server's copy of a closing. */
export interface SyncedClosingRow {
  id: string;
  shift_id: string;
  version: number;
  closed_at: string;
  late_price_reading: number;
}
export interface SegmentRow {
  closing_id: string;
  nozzle_id: string;
  segment: number;
  /** Null for a closing from before corrections existed: the shift's own opening meter holds. */
  opening_meter: string | null;
  price_kobo: string;
  end_meter: string;
  returned_milli: string;
  sold_milli: string;
  value_kobo: string;
  estimated: number;
}
export interface TerminalRow {
  shift_id: string | null;
  trading_day: string;
  label: string;
  total_kobo: string;
  entered_at: string;
  reason?: string | null;
  by_name?: string | null;
  late?: number | null;
}

export function terminalStates(rows: readonly TerminalRow[]): TerminalState[] {
  return rows.map((row) => ({
    shiftId: row.shift_id,
    tradingDay: row.trading_day,
    label: row.label,
    totalKobo: BigInt(row.total_kobo),
    enteredAt: syncedTime(row.entered_at),
    reason: row.reason ?? null,
    byName: row.by_name ?? null,
    late: row.late === 1,
  }));
}

interface Rows {
  /** Made here and not answered by the server yet, oldest first. */
  closings: readonly ClosingRow[];
  synced: readonly SyncedClosingRow[];
  segments: readonly SegmentRow[];
}
interface StationInfo {
  id: string;
  nozzles: readonly NozzleState[];
  prices: readonly PriceRecord[];
  tradingDayStart: string;
}
type Figures = Pick<ReportState, 'version' | 'closedAt' | 'latePriceReading' | 'nozzles'>;

/** Newest first. */
export function reportStates(
  shifts: readonly KnownShift[],
  rows: Rows,
  station: StationInfo,
): ReportState[] {
  return shifts
    .flatMap((shift): ReportState[] => {
      if (shift.status === 'open' || shift.counts.length === 0) return [];
      const figures = syncedFigures(shift, rows, station) ?? localFigures(shift, rows, station);
      if (!figures) return [];
      return [
        {
          shiftId: shift.id,
          attendantName: shift.attendantName,
          attendantRole: shift.attendantRole,
          status: shift.status,
          tradingDay: shift.tradingDay ?? tradingDayOf(shift.openedAt, station.tradingDayStart),
          openedAt: shift.openedAt,
          counts: shift.counts,
          ...figures,
        },
      ];
    })
    .sort((a, b) => b.openedAt.getTime() - a.openedAt.getTime());
}

function syncedFigures(shift: KnownShift, rows: Rows, station: StationInfo): Figures | null {
  const closing = rows.synced
    .filter((row) => row.shift_id === shift.id)
    .sort((a, b) => a.version - b.version)
    .at(-1);
  const segments = rows.segments.filter((row) => row.closing_id === closing?.id);
  if (!closing || segments.length === 0) return null;
  return {
    version: closing.version,
    closedAt: syncedTime(closing.closed_at),
    latePriceReading: closing.late_price_reading === 1,
    nozzles: inStationOrder(shift.nozzleIds, station.nozzles).map((id) => {
      const parts = segments
        .filter((row) => row.nozzle_id === id)
        .sort((a, b) => a.segment - b.segment);
      const total = (key: 'returned_milli' | 'sold_milli' | 'value_kobo') =>
        parts.reduce((sum, part) => sum + BigInt(part[key]), 0n);
      return {
        ...named(id, station.nozzles),
        openingMeter: parts[0]?.opening_meter ?? shift.openingMeters[id] ?? '',
        closingMeter: parts.at(-1)?.end_meter ?? '',
        testedMilli: total('returned_milli'),
        soldMilli: total('sold_milli'),
        valueKobo: total('value_kobo'),
        prices: parts.map((part) => ({
          priceKobo: BigInt(part.price_kobo),
          soldMilli: BigInt(part.sold_milli),
          valueKobo: BigInt(part.value_kobo),
          estimated: part.estimated === 1,
        })),
      };
    }),
  };
}

/** Null when this device can't work it out, such as without a price: the server's answer brings it. */
function localFigures(shift: KnownShift, rows: Rows, station: StationInfo): Figures | null {
  const closing = rows.closings.filter((row) => row.shift_id === shift.id).at(-1);
  const last = shift.counts.at(-1);
  if (!closing || !last) return null;
  const meters = Object.fromEntries(
    (JSON.parse(closing.nozzles) as { nozzle_id: string; closing_meter: string }[]).map((row) => [
      row.nozzle_id,
      row.closing_meter,
    ]),
  );
  const closedAt = syncedTime(closing.declared_at);
  const { id, nozzles, prices } = station;
  const outcome = closingTotals(shift, nozzles, prices, id, meters, closedAt, last);
  if ('problem' in outcome) return null;
  return {
    version: 1,
    closedAt,
    latePriceReading: outcome.totals.latePriceReading,
    nozzles: outcome.totals.nozzles.map((result) => ({
      ...named(result.nozzleId, nozzles),
      openingMeter: shift.openingMeters[result.nozzleId] ?? '',
      closingMeter: meters[result.nozzleId] ?? '',
      testedMilli: result.returned,
      soldMilli: result.sold,
      valueKobo: result.valueKobo,
      prices: result.segments.map(({ priceKobo, sold, valueKobo, estimated }) => ({
        priceKobo,
        soldMilli: sold,
        valueKobo,
        estimated,
      })),
    })),
  };
}

function inStationOrder(ids: readonly string[], nozzles: readonly NozzleState[]): string[] {
  const known = nozzles.map(({ id }) => id).filter((id) => ids.includes(id));
  return [...known, ...ids.filter((id) => !known.includes(id))];
}

/** A nozzle archived since the shift is no longer on the device, so its name is not known here. */
function named(id: string, nozzles: readonly NozzleState[]) {
  const nozzle = nozzles.find((each) => each.id === id);
  return {
    nozzleId: id,
    label: nozzle?.label ?? '?',
    productName: nozzle?.productName ?? '',
    unit: nozzle?.unit ?? 'litre',
  };
}

/** BR-SHF-13: until payroll (Phase 2) a closed shift's shortage is recorded and charged to nobody. */
export function isUncharged(report: ReportState): boolean {
  return report.status === 'closed' && report.counts.at(-1)!.varianceKobo < 0n;
}

export interface CardReport extends CardCheck {
  terminals: TerminalState[];
  /**
   * SHF-13 (P1.4 walk): the station's day card, when no terminal served the whole station and each shift
   * with card sales entered its own totals: it says so, not "Card sales recorded ₦0.00".
   */
  inShifts?: boolean;
  /** ADR 0038: the day's card also covers a shop till, which used one of these terminals. */
  withShop?: boolean;
}

/** SHF-13: no day totals, and every shift with card sales has its own terminal totals. */
export function enteredInShifts(
  dayTerminals: readonly unknown[],
  shifts: readonly { cardKobo: bigint; terminals: readonly unknown[] }[],
): boolean {
  return (
    dayTerminals.length === 0 &&
    shifts.some((shift) => shift.terminals.length > 0) &&
    shifts.every((shift) => shift.terminals.length > 0 || shift.cardKobo === 0n)
  );
}

const ofDay = (entries: readonly TerminalState[], day: string) =>
  standingWithChanges(
    entries.filter((entry) => entry.shiftId === null && entry.tradingDay === day),
  );
const unitOf = (report: ReportState, entries: readonly TerminalState[]) => ({
  cardKobo: cardSalesOf(report),
  terminals: standingWithChanges(entries.filter((entry) => entry.shiftId === report.shiftId)),
});
const tillsOf = (shopTills: readonly ShopTill[], day: string) =>
  shopTills
    .filter((till) => till.tradingDay === day)
    .map((till) => ({
      cardKobo: till.cardKobo,
      terminals: till.terminals.map((total): TerminalState => ({
        ...total,
        shiftId: null,
        tradingDay: day,
      })),
    }));

/**
 * BR-SHF-09 for one shift (ADR 0007 item 9): the terminals that served only this shift give its own
 * difference; without them, or when the shop used one of them too (ADR 0038), its card sales are checked in the day's,
 * and the report says so.
 */
export function shiftCard(
  report: ReportState,
  entries: readonly TerminalState[],
  shopTills: readonly ShopTill[] = [],
): CardReport {
  const unit = unitOf(report, entries);
  const cards = dayCards(
    ofDay(entries, report.tradingDay),
    [unit],
    tillsOf(shopTills, report.tradingDay),
  );
  return { terminals: unit.terminals, ...cards.shifts[0]! };
}

/** BR-SHF-09 at day close: the terminals that served the whole station, or the forecourt and the shop both. */
export function dayCard(
  day: string,
  reports: readonly ReportState[],
  entries: readonly TerminalState[],
  shopTills: readonly ShopTill[] = [],
): CardReport {
  const shifts = reports
    .filter((report) => report.tradingDay === day)
    .map((report) => unitOf(report, entries));
  const cards = dayCards(ofDay(entries, day), shifts, tillsOf(shopTills, day));
  return {
    ...cards.day,
    inShifts: enteredInShifts(cards.day.terminals, shifts),
    withShop: cards.tills.some(({ basis }) => basis === 'day'),
  };
}

/** PRD-GAPS No. 112: each shop till of the day that was counted, its card sales against its own terminals. */
export function shopTillCards(
  day: string,
  reports: readonly ReportState[],
  entries: readonly TerminalState[],
  shopTills: readonly ShopTill[],
): { till: ShopTill; card: CardReport }[] {
  const tills = shopTills.filter((till) => till.tradingDay === day);
  const units = tillsOf(tills, day);
  const shifts = reports
    .filter((report) => report.tradingDay === day)
    .map((report) => unitOf(report, entries));
  const cards = dayCards(ofDay(entries, day), shifts, units);
  return tills.map((till, i) => ({
    till,
    card: { terminals: units[i]!.terminals, ...cards.tills[i]! },
  }));
}

/** BR-SHF-09, POS-12: the shift's card sales, its shop's included, as the terminals took them. */
const cardSalesOf = (report: ReportState) =>
  report.counts.at(-1)!.cardKobo + (report.shop?.cardKobo ?? 0n);

/** SHF-13, SHF-15 (ADR 0011): a day read from the server, for reading only. */
export interface PastDay {
  tradingDay: string;
  reports: ReportState[];
  /** By shift id. */
  cards: Record<string, CardReport>;
  /** The terminals that served the whole station. */
  card: CardReport;
  openShifts: number;
}

/**
 * The server's report of a day in the shape the phone's screens show. The server's figures are used as
 * they come: nothing is worked out again here, so they match the web's to the kobo.
 */
export function pastDay(tradingDay: string, day: ShiftDay): PastDay {
  const reports = day.shifts
    .map((shift): ReportState => {
      const counts = shift.declarations.map((each, index) =>
        countOf(each, index === shift.declarations.length - 1 && shift.status === 'closed'),
      );
      return {
        shiftId: shift.shiftId,
        attendantName: shift.attendantName,
        attendantRole: shift.attendantRole,
        status: shift.status,
        version: shift.version,
        tradingDay,
        openedAt: new Date(shift.openedAt),
        closedAt: new Date(shift.closedAt),
        latePriceReading: shift.latePriceReading,
        nozzles: shift.nozzles.map((nozzle) => ({
          nozzleId: nozzle.nozzleId,
          label: nozzle.label,
          productName: nozzle.productName,
          unit: nozzle.unit,
          openingMeter: nozzle.openingMeter,
          closingMeter: nozzle.closingMeter,
          testedMilli: BigInt(nozzle.testedMilli),
          soldMilli: BigInt(nozzle.soldMilli),
          valueKobo: BigInt(nozzle.valueKobo),
          prices: nozzle.prices.map((price) => ({
            priceKobo: BigInt(price.priceKobo),
            soldMilli: BigInt(price.soldMilli),
            valueKobo: BigInt(price.valueKobo),
            estimated: price.estimated,
          })),
        })),
        counts,
        ...(shift.shop && {
          shop: {
            cashKobo: BigInt(shift.shop.cashKobo),
            cardKobo: BigInt(shift.shop.cardKobo),
            transferKobo: BigInt(shift.shop.transferKobo),
          },
        }),
      };
    })
    .sort((a, b) => b.openedAt.getTime() - a.openedAt.getTime());
  return {
    tradingDay,
    reports,
    cards: Object.fromEntries(
      day.shifts.map((shift) => [shift.shiftId, cardOf(shift.card, shift.shiftId, tradingDay)]),
    ),
    card: {
      ...cardOf(day.card, null, tradingDay),
      withShop: day.withShop ?? false,
      inShifts: enteredInShifts(
        day.card.terminals,
        day.shifts.map((shift) => ({
          cardKobo: BigInt(shift.card.cardSalesKobo),
          terminals: shift.card.terminals,
        })),
      ),
    },
    openShifts: day.openShifts,
  };
}

/**
 * The server sends no band: a count it closed without a decision was within the limit, and one still
 * waiting needs a decision. Only the words of a count without a decision use it.
 */
function countOf(item: ShiftDeclarationItem, closedWithout: boolean): CountState {
  return {
    id: item.id,
    expectedSalesKobo: BigInt(item.expectedSalesKobo),
    cardKobo: BigInt(item.cardKobo),
    transferKobo: BigInt(item.transferKobo),
    expectedCashKobo: BigInt(item.expectedCashKobo),
    declaredCashKobo: BigInt(item.declaredCashKobo),
    varianceKobo: BigInt(item.varianceKobo),
    band: closedWithout && item.decision === null ? 'automatic' : 'manager',
    pettyCashKobo: BigInt(item.pettyCashKobo ?? '0'),
    afterExpenses: item.afterExpenses
      ? {
          expectedCashKobo: BigInt(item.afterExpenses.expectedCashKobo),
          varianceKobo: BigInt(item.afterExpenses.varianceKobo),
        }
      : null,
    createdBy: '',
    declaredAt: new Date(item.declaredAt),
    decision: item.decision && {
      approved: item.decision.decision === 'approve',
      comment: item.decision.comment,
      byName: item.decision.decidedByName,
    },
  };
}

function cardOf(item: CardCheckItem, shiftId: string | null, tradingDay: string): CardReport {
  return {
    terminals: item.terminals.map((terminal) => ({
      shiftId,
      tradingDay,
      label: terminal.label,
      totalKobo: BigInt(terminal.totalKobo),
      // Not sent: only the standing total of each terminal is.
      enteredAt: new Date(0),
      changes: (terminal.changes ?? []).map((change) => ({
        beforeKobo: BigInt(change.beforeKobo),
        totalKobo: BigInt(change.totalKobo),
        at: new Date(change.at),
        byName: change.byName,
        reason: change.reason,
        late: change.late,
      })),
    })),
    cardSalesKobo: BigInt(item.cardSalesKobo),
    differenceKobo: item.differenceKobo === null ? null : BigInt(item.differenceKobo),
    alert: item.alert,
    basis: item.basis,
  };
}
