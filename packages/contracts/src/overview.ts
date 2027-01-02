import { z } from 'zod';
import type { MeterMismatchReason, RECORDING_MODES, ShiftReport } from './shifts.js';

// RPT-01, RPT-14 (web redesign part A, README section 10): a trading day across the caller's stations, for
// Home and Shifts. Amounts are strings of kobo, quantities thousandths of the product's unit.

/** Without a day, the trading day now (BR-NUM-04). */
export const overviewQuery = z.object({ tradingDay: z.iso.date('Choose a day').optional() });

/** The last 14 trading days ending on `tradingDay`, of one station or of all the caller may read. */
export const overviewTrendQuery = overviewQuery.extend({
  stationId: z.guid('Choose a station').optional(),
});

/** One product's sales. */
export interface OverviewFuel {
  productId: string;
  name: string;
  /** SET-02: PMS, AGO, DPK or LPG for a preset, null for a product the business added. */
  presetKey: string | null;
  /** litre, kg or scm. */
  unit: string;
  soldMilli: string;
  valueKobo: string;
}

export interface OverviewTotals {
  /** Closed shifts by their reports, plus what open shifts that record each sale have rung up so far. */
  salesKobo: string;
  fuels: OverviewFuel[];
  /** BR-SHF-07: counted shifts only, short netted against over, as the shift reports do. */
  cashDifferenceKobo: string;
  countedShifts: number;
  waitingShifts: number;
  openShifts: number;
  /** Open shifts recorded as totals: in no sales figure until they close. */
  reportAtClose: number;
  /** How customers paid; cash is what the sales leave after card and transfer. */
  paid: { cashKobo: string; cardKobo: string; transferKobo: string };
}

/** RPT-01: the rest of a day's figures, of a station or the company; from the daily figures (RPT-13). */
export interface OverviewFigures {
  /** Whether a shift of the day gave any fuel figure: without one, fuel sales are not recorded, never 0. */
  fuelRecorded: boolean;
  /** Shop sales less what was given back; null without a till. */
  shopKobo: string | null;
  /** Counted shifts and mart tills together; null while nothing is counted, never 0. */
  cashDifferenceKobo: string | null;
  countedTills: number;
  waitingTills: number;
  /** SHF-13: terminals less card sales; null until a terminal's total is entered. */
  cardDifferenceKobo: string | null;
  /** WET-07: loss (below zero) or gain of the tanks kept in litres; null while no tank has both its dips. */
  wetStock: {
    varianceMilli: string | null;
    /** Tanks kept in litres with a dip missing: in no figure. */
    missing: number;
    /** LPG by the kilogram, never added to litres. */
    otherUnits: { unit: string; varianceMilli: string }[];
  };
  /** `approvedKobo` is null when the day has no expense of any state: nothing recorded, never 0. */
  expenses: { approvedKobo: string | null; pendingKobo: string };
  /** Null while no drawer is counted. */
  toLodgeKobo: string | null;
  alerts: { kind: 'waiting' | 'card' | 'tank' | 'expense' | 'sync'; count: number }[];
}

export interface OverviewStation {
  stationId: string;
  name: string;
  /** The latest sync of any of the station's devices, or null when none has synced. */
  lastSyncedAt: string | null;
  /** RPT-01: no sync for six hours up to now, or up to the end of a day that is over, so the station's figures are incomplete. */
  lateSync: boolean;
  /**
   * BR-SHF-09: the day's terminal totals less the card sales they cover, when that is more than ₦500 either
   * way (an alert); otherwise null. Shift reports shows it for the station and day.
   */
  cardAlertKobo: string | null;
  /** With an alert: the terminal totals and the recorded card sales they were checked against. */
  cardAmounts: CardAmounts | null;
  totals: OverviewTotals;
  figures: OverviewFigures;
}

/**
 * One shift of the day, as Home and Shifts list it. Today's list also has every shift still open, or reopened
 * and waiting for its correction, from an earlier trading day: listed with its own day, its sales in that day.
 */
export interface OverviewShift {
  shiftId: string;
  /** The shift's own trading day; another day than the overview's for a shift carried over. */
  tradingDay: string;
  stationId: string;
  stationName: string;
  attendantName: string | null;
  /** The pumps whose nozzles the shift holds, by name. */
  pumps: string[];
  openedAt: string;
  closedAt: string | null;
  mode: (typeof RECORDING_MODES)[number];
  status: 'open' | 'pending_approval' | 'closed' | 'reopened';
  /** null for an open shift recorded as totals: it reports at close. */
  salesKobo: string | null;
  /** The latest count's difference, null until the cash is counted ("Not counted yet", never ₦0.00). */
  varianceKobo: string | null;
  /** BR-SHF-09: the shift's own terminal totals less its card sales, when that is an alert; otherwise null. */
  cardAlertKobo: string | null;
  /** With an alert: the terminal totals and the recorded card sales they were checked against. */
  cardAmounts: CardAmounts | null;
}

/** PRD-GAPS No. 112 (ADR 0038): a shop till whose own terminal totals are more than ₦500 from its card sales. */
export interface OverviewTillAlert {
  tillId: string;
  stationId: string;
  stationName: string;
  cashierName: string | null;
  tradingDay: string;
  openedAt: string;
  cardAlertKobo: string;
  cardAmounts: CardAmounts;
}

/** BR-SHF-09: the two sides of a card check, from the same check as the alert. */
export interface CardAmounts {
  terminalKobo: string;
  recordedKobo: string;
}

export interface Overview {
  tradingDay: string;
  /** Every station the caller may read cash reports of, by name. */
  stations: OverviewStation[];
  /** All of them added up. */
  totals: OverviewTotals;
  figures: OverviewFigures;
  /** False for a day that is over. */
  today: boolean;
  /** Oldest first. */
  shifts: OverviewShift[];
  /** Oldest first. Missing from an older server. */
  tillAlerts?: OverviewTillAlert[];
}

export interface OverviewFuelAmount {
  /** Products sold by the litre only. */
  litresMilli: string;
  valueKobo: string;
}

/** RPT-01 (web redesign part B): Sales by day, Which station is short this week, and last week's same weekday. */
export interface OverviewTrend {
  /** Oldest first, 14 trading days; the last is the one asked for. */
  days: {
    tradingDay: string;
    pms: OverviewFuelAmount;
    ago: OverviewFuelAmount;
    other: OverviewFuelAmount;
    total: OverviewFuelAmount;
    shopKobo: string;
    /** False when no shift of the day is recorded: its zeros say "Not recorded", as in the daily sales report. */
    recorded: boolean;
  }[];
  /** The last 7 of the days, every station the caller may read, largest shortage first. */
  week: { stationId: string; name: string; differenceKobo: string | null }[];
  /**
   * Fuel sales against the same weekday last week, in tenths of a per cent. For today, sales entered one by one up to this
   * time on both days; null when either day has a shift recorded as totals, or no sale.
   */
  lastWeek: { tradingDay: string; changeTenths: string; upTo: string | null } | null;
}

/**
 * RPT-01, the shift panel (README section 7): one shift with the figures the panel shows. A counted shift
 * brings its shift report, so the panel, the report and the PDF agree to the kobo.
 */
export interface OverviewShiftDetail {
  shift: OverviewShift;
  /** A shift that has closed (waiting, closed or reopened), as Shift reports shows it. */
  report: ShiftReport | null;
  /** A shift still open: its meters at opening and what it has rung up so far. */
  open: OpenShiftFigures | null;
  /** BR-SHF-03, SHF-14: nozzles opened at another reading than their last closing meter. */
  mismatches: MeterMismatch[];
}

/** Kobo and thousandths of the product's unit. Meters as read: "1040.50". */
export interface OpenShiftFigures {
  nozzles: {
    nozzleId: string;
    label: string;
    productName: string;
    unit: string;
    openingMeter: string;
    /** Rung up on this nozzle so far; null for a shift recorded as totals, which has no sales until it closes. */
    soldMilli: string | null;
    valueKobo: string | null;
    /** The price in force now, or null when the product has none. */
    priceKobo: string | null;
  }[];
  /** null for a shift recorded as totals. */
  salesKobo: string | null;
  cardKobo: string | null;
  transferKobo: string | null;
  cashExpectedKobo: string | null;
}

export interface MeterMismatch {
  nozzleId: string;
  label: string;
  /** The nozzle's last closing meter, and the reading the shift opened at. */
  previousMeter: string;
  openingMeter: string;
  reason: MeterMismatchReason | null;
  note: string | null;
}
