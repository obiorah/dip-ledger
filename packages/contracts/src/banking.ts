import { z } from 'zod';

// RPT-09 (P1.7, ADR 0025): the business's bank accounts and the cash taken to them. Amounts are strings of digits in
// kobo.

const text = (max: number, missing: string) => z.string().trim().min(1, missing).max(max);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((value) => value || null);

/** A bank account of the business. Only the last four digits of its number are asked for. */
export const bankAccountInput = z.strictObject({
  bankName: text(60, 'Type the name of the bank'),
  name: text(60, 'Type what you call the account'),
  lastDigits: z
    .string()
    .trim()
    .regex(/^(\d{4})?$/, 'Type the last four digits of the account number')
    .nullish()
    .transform((value) => value || null),
});
export type BankAccountInput = z.input<typeof bankAccountInput>;

export const bankAccountChange = z.strictObject({ archived: z.boolean() });
export type BankAccountChange = z.input<typeof bankAccountChange>;

export interface BankAccount {
  id: string;
  bankName: string;
  name: string;
  lastDigits: string | null;
  archived: boolean;
}

export const lodgementsQuery = z.strictObject({
  from: z.iso.date(),
  to: z.iso.date(),
  stationId: z.uuid().optional(),
});
export type LodgementsQuery = z.input<typeof lodgementsQuery>;

/** The most trading days one lodgement can be for. */
export const LODGEMENT_MAX_DAYS = 31;

/** RPT-09: cash paid in, for the trading days it is from. `id` makes a retry the same lodgement. */
export const lodgementInput = z.strictObject({
  id: z.uuid(),
  stationId: z.uuid('Choose the station'),
  bankAccountId: z.uuid('Choose the bank account'),
  amountKobo: z
    .string()
    .regex(/^\d{1,15}$/, 'Type the amount in naira')
    .transform((value) => BigInt(value))
    .refine((value) => value > 0n, 'The amount must be more than zero'),
  reference: text(60, 'Type the teller number or reference'),
  lodgedOn: z.iso.date('Choose the day it was lodged'),
  tradingDays: z
    .array(z.iso.date())
    .min(1, 'Choose the trading days it is for')
    .max(LODGEMENT_MAX_DAYS, `Choose ${LODGEMENT_MAX_DAYS} days or fewer`)
    .refine((days) => new Set(days).size === days.length, 'A day is there twice'),
  note: optionalText(300),
});
export type LodgementInput = z.input<typeof lodgementInput>;

export const lodgementReversalInput = z.strictObject({
  reason: text(300, 'Type why it is reversed'),
});
export type LodgementReversalInput = z.input<typeof lodgementReversalInput>;

/** RPT-09: one station's trading day: the cash there was to lodge and what was lodged for it. */
export interface LodgementDay {
  stationId: string;
  tradingDay: string;
  /** Null when no shift or till counted cash on that day. */
  toLodgeKobo: string | null;
  lodgedKobo: string;
  /** Lodged less to lodge: below zero is still to lodge. */
  differenceKobo: string;
  /** The station's differences from the first day of the period on. */
  runningKobo: string;
  /** False while a shift or till of the day is open or waits for approval. */
  final: boolean;
}

export interface Lodgement {
  id: string;
  stationId: string;
  stationName: string;
  accountText: string;
  amountKobo: string;
  reference: string;
  lodgedOn: string;
  note: string | null;
  days: { tradingDay: string; amountKobo: string }[];
  recordedBy: string | null;
  recordedAt: string;
  reversal: { reason: string; by: string | null; at: string } | null;
  hasSlip: boolean;
}

export interface LodgementsPage {
  days: LodgementDay[];
  /** Newest first: those lodged in the period or for a day in it. Reversed ones are shown and count nowhere. */
  lodgements: Lodgement[];
}
