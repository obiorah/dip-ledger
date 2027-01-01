// RPT-09 (P1.7): what the Bank page works out, kept apart from the page so it can be tested.
import type { LodgementDay, LodgementInput } from '@dip-ledger/contracts';
import { parseNaira } from '@dip-ledger/domain';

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
