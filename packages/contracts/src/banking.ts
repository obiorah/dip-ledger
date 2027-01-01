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

/** RPT-09: the day a station's running total starts, when that is later than its first lodgement; null = there. */
export const lodgementStartInput = z.strictObject({
  stationId: z.uuid('Choose the station'),
  startDay: z.iso.date('Choose a day').nullable(),
});
export type LodgementStartInput = z.input<typeof lodgementStartInput>;

/** RPT-09: where a station's running total starts, and what came before the period. */
export interface LodgementStart {
  stationId: string;
  /** Null while no lodgement is recorded and no day is set: there is no running total yet. */
  startDay: string | null;
  /** The later day the owner set, or null. */
  setDay: string | null;
  /** The differences from the start day until the period; null when the period starts on or before it. */
  broughtForwardKobo: string | null;
}

/** RPT-09: one station's trading day: the cash there was to lodge and what was lodged for it. */
export interface LodgementDay {
  stationId: string;
  tradingDay: string;
  /** Null when no shift or till counted cash on that day. */
  toLodgeKobo: string | null;
  lodgedKobo: string;
  /** Lodged less to lodge: below zero is still to lodge. */
  differenceKobo: string;
  /** The station's differences from its start day on; null before it. */
  runningKobo: string | null;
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
  starts: LodgementStart[];
  /** Newest first: those lodged in the period or for a day in it. Reversed ones are shown and count nowhere. */
  lodgements: Lodgement[];
}

// RPT-09 (ADR 0026): bank statements. Their lines are customers' names and amounts: for owners and accountants of the
// whole business only.

const column = z.number().int().min(0).max(200);
/** Which column holds what, from 0; the heading row counts from 1. As domain StatementColumns. */
export const statementColumns = z
  .strictObject({
    headingRow: z.number().int().min(1).max(1000),
    date: column,
    amount: column.nullable(),
    credit: column.nullable(),
    debit: column.nullable(),
    narration: column,
    reference: column.nullable(),
  })
  .refine(
    ({ amount, credit, debit }) =>
      amount !== null ? credit === null && debit === null : credit !== null && debit !== null,
    { path: ['amount'], message: 'Choose one amount column, or a credit and a debit column' },
  );
export type StatementColumnsInput = z.input<typeof statementColumns>;

const statementFile = {
  bankAccountId: z.uuid('Choose the bank account'),
  /** The file's text. The API counts its bytes. */
  text: z.string().min(1, 'The file is empty'),
  /** Rows the person leaves out by hand. */
  leaveOut: z.array(z.number().int().min(1)).max(50, 'Leave out 50 rows or fewer').default([]),
};

export const statementPreviewInput = z.strictObject({
  ...statementFile,
  /** Left out at first: then last time's columns, or what the headings say. */
  columns: statementColumns.nullish().transform((value) => value ?? null),
});
export type StatementPreviewInput = z.input<typeof statementPreviewInput>;

export const statementImportInput = z.strictObject({
  ...statementFile,
  id: z.uuid(),
  fileName: z
    .string()
    .trim()
    .transform((name) => name.slice(0, 200) || 'statement.csv'),
  columns: statementColumns,
  /** For each group of lines only a person can tell apart, by its first row: how many of them are new. */
  decisions: z.array(z.strictObject({ row: z.number().int(), add: z.number().int().min(0) })),
});
export type StatementImportInput = z.input<typeof statementImportInput>;

/** Lines that may be in the bank once, seen in two statements, or more often. */
export interface UnsureLines {
  row: number;
  day: string;
  amountKobo: string;
  narration: string;
  reference: string | null;
  inFile: number;
  known: number;
  /** The fewest and the most of them that can be new. */
  least: number;
  most: number;
}

export interface StatementPreview {
  /** The file's first rows, as they are. */
  rows: string[][];
  columns: z.infer<typeof statementColumns> | null;
  /** Whether the columns are those chosen last time for this account. */
  remembered: boolean;
  /** The first lines as they would be imported. */
  lines: {
    row: number;
    day: string;
    amountKobo: string;
    narration: string;
    reference: string | null;
  }[];
  problems: { row: number; column: string; message: string }[];
  moreProblems: number;
  summary: {
    from: string;
    to: string;
    lines: number;
    inKobo: string;
    outKobo: string;
    /** New for sure, and read before for sure. The unsure ones are in neither. */
    added: number;
    known: number;
    passedOver: number;
  } | null;
  unsure: UnsureLines[];
}

export interface BankStatement {
  id: string;
  accountText: string;
  fileName: string;
  from: string;
  to: string;
  linesInFile: number;
  linesAdded: number;
  importedBy: string | null;
  importedAt: string;
  /** How many of its lines are matched: it cannot be taken back while any is. */
  matched: number;
  reversal: { reason: string; by: string | null; at: string } | null;
}

export const bankPeriodQuery = z.strictObject({ from: z.iso.date(), to: z.iso.date() });
export type BankPeriodQuery = z.input<typeof bankPeriodQuery>;

export const TRANSFER_RECORD_KINDS = ['fuel_sale', 'shop_payment', 'shift_total'] as const;
export type TransferRecordKind = (typeof TRANSFER_RECORD_KINDS)[number];

/** A transfer a station recorded: a sale's, or all of a shift that is recorded as totals. */
export interface TransferRecord {
  kind: TransferRecordKind;
  id: string;
  stationName: string;
  /** In the calendar, in Lagos. */
  day: string;
  /** When it was paid; null for a shift's total. */
  at: string | null;
  amountKobo: string;
  /** What no line is matched to yet: less than the amount for a shift's total that is partly matched. */
  openKobo: string;
  reference: string | null;
  /** Who recorded it. */
  by: string | null;
  /** Whether a statement covers its day, so the money should be there. */
  covered: boolean;
}

export interface BankLine {
  id: string;
  accountText: string;
  day: string;
  amountKobo: string;
  narration: string;
  reference: string | null;
}

/** How many of each list are sent, and of the transfers a line may be: the same round amount is paid all day. */
export const TRANSFERS_LISTED = 500;
export const TRANSFER_CHOICES = 20;

/** Each list has its first TRANSFERS_LISTED, oldest first; `counts` says how many there are. */
export interface TransferMatching {
  /** One transfer and one line that fit each other and nothing else. */
  suggested: { record: TransferRecord; line: BankLine }[];
  /** "Recorded, not in the bank": `mayBe` are the lines that fit. */
  recordedOnly: (TransferRecord & { mayBe: string[] })[];
  /**
   * "In the bank, not recorded": money in only. `mayBe` are the records that fit, as "kind:id", and `others` those of
   * the same amount on another day, or shifts recorded as totals with as much still open: the nearest first.
   */
  bankOnly: (BankLine & { mayBe: string[]; others: string[] })[];
  /** The records named in `bankOnly`. */
  choices: TransferRecord[];
  counts: { suggested: number; recordedOnly: number; bankOnly: number; matched: number };
  matched: {
    id: string;
    line: BankLine;
    /** Null when the sale was voided, or the shift's total changed kind, after it was matched. */
    record: TransferRecord | null;
    by: string | null;
    at: string;
  }[];
  /** The accounts' last imported day, to say how far the bank is known. */
  known: { accountText: string; to: string }[];
}

export const bankMatchInput = z.strictObject({
  pairs: z
    .array(
      z.strictObject({
        lineId: z.uuid(),
        kind: z.enum(TRANSFER_RECORD_KINDS),
        recordId: z.uuid(),
      }),
    )
    .min(1, 'Choose what to match')
    .max(500, 'Match 500 or fewer at once'),
});
export type BankMatchInput = z.input<typeof bankMatchInput>;
