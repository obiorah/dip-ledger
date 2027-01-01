// RPT-09 (P1.7): what the Bank page works out, kept apart from the page so it can be tested.
import type {
  LodgementDay,
  LodgementInput,
  StatementColumnsInput,
  TransferRecord,
} from '@dip-ledger/contracts';
import { parseNaira, STATEMENT_MAX_BYTES } from '@dip-ledger/domain';
import { naira } from './expenses';

export interface LodgementForm {
  bankAccountId: string;
  amount: string;
  reference: string;
  lodgedOn: string;
  note: string;
  days: readonly string[];
}

/** The form, checked before it is sent. The API checks it again. */
export function lodgementInputOf(
  id: string,
  stationId: string,
  form: LodgementForm,
): LodgementInput {
  if (!stationId) throw new Error('Choose the station.');
  if (form.days.length === 0) throw new Error('Tick the trading days the cash is from.');
  if (!form.bankAccountId) throw new Error('Choose the bank account.');
  const kobo = parseNaira(form.amount);
  if (kobo === null || kobo <= 0n)
    throw new Error('Type the amount in naira, more than nothing, with at most 2 decimal places.');
  if (!form.reference.trim()) throw new Error('Type the teller number or reference.');
  if (!form.lodgedOn) throw new Error('Choose the day it was lodged.');
  if (form.days.some((day) => day > form.lodgedOn))
    throw new Error('A trading day is after the day it was lodged.');
  return {
    id,
    stationId,
    bankAccountId: form.bankAccountId,
    amountKobo: kobo.toString(),
    reference: form.reference.trim(),
    lodgedOn: form.lodgedOn,
    tradingDays: [...form.days].sort(),
    note: form.note.trim() || null,
  };
}

/** A station's days that still have cash to lodge. */
export const daysToLodge = (days: readonly LodgementDay[], stationId: string): LodgementDay[] =>
  days.filter((day) => day.stationId === stationId && BigInt(day.differenceKobo) < 0n);

/** What the ticked days still have to lodge together. */
export const stillToLodge = (days: readonly LodgementDay[], ticked: readonly string[]): bigint =>
  days
    .filter((day) => ticked.includes(day.tradingDay))
    .reduce(
      (sum, day) => (BigInt(day.differenceKobo) < 0n ? sum - BigInt(day.differenceKobo) : sum),
      0n,
    );

/** An amount of a statement: money out with the minus before the ₦. */
export const signedNaira = (kobo: string) =>
  kobo.startsWith('-') ? `-${naira(kobo.slice(1))}` : naira(kobo);

/** RPT-09: the statement's text, or an error in plain words. The API checks it again. */
export async function statementText(file: File): Promise<string> {
  if (/\.(xlsx?|pdf)$/i.test(file.name))
    throw new Error('This is not a CSV file. Open it in Excel and save it as CSV.');
  const text = await file.text();
  // Sent as JSON, every quote takes one more byte, and a request is limited to 2 MB.
  const sent = new TextEncoder().encode(JSON.stringify(text)).length;
  if (file.size > STATEMENT_MAX_BYTES || sent > 1_900_000)
    throw new Error('The file is larger than 1.5 MB. Import a shorter period.');
  return text;
}

export type ColumnKey = Exclude<keyof StatementColumnsInput, 'headingRow'>;

/** Another column for one of the fields. An amount column replaces credit and debit, and the other way round. */
export function withColumn(
  columns: StatementColumnsInput,
  key: ColumnKey,
  at: number | null,
): StatementColumnsInput {
  const next = { ...columns, [key]: at };
  if (at === null) return next;
  if (key === 'amount') return { ...next, credit: null, debit: null };
  if (key === 'credit' || key === 'debit') return { ...next, amount: null };
  return next;
}

/** Whether the columns say enough to read the lines: one amount, or both credit and debit. */
export const columnsComplete = ({ amount, credit, debit }: StatementColumnsInput): boolean =>
  amount !== null || (credit !== null && debit !== null);

/** A record's key in the lists, as the API names it in `mayBe`. */
export const recordKey = (record: Pick<TransferRecord, 'kind' | 'id'>) =>
  `${record.kind}:${record.id}`;
