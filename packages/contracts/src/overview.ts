import { z } from 'zod';
import type { MeterMismatchReason, RECORDING_MODES, ShiftReport } from './shifts.js';

// RPT-01, RPT-14 (web redesign part A, README section 10): a trading day across the caller's stations, for
// Home and Shifts. Amounts are strings of kobo, quantities thousandths of the product's unit.

/** Without a day, the trading day now (BR-NUM-04). */
export const overviewQuery = z.object({ tradingDay: z.iso.date('Choose a day').optional() });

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

export interface OverviewStation {
  stationId: string;
  name: string;
  /** The latest sync of any of the station's devices, or null when none has synced. */
  lastSyncedAt: string | null;
  /** RPT-01: no sync for six hours, so the station's figures are incomplete. */
  lateSync: boolean;
  /**
   * BR-SHF-09: the day's terminal totals less the card sales they cover, when that is more than ₦500 either
   * way (an alert); otherwise null. Shift reports shows it for the station and day.
   */
  cardAlertKobo: string | null;
  /** With an alert: the terminal totals and the recorded card sales they were checked against. */
  cardAmounts: CardAmounts | null;
  totals: OverviewTotals;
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
  /** Oldest first. */
  shifts: OverviewShift[];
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
