import { formatNaira } from '@dip-ledger/domain';
import { t } from '../i18n';
import { takings, type NozzleState, type ShiftState } from '../sync/shifts';

/** A shift's worker by name, or "someone" until the name has synced. */
export const nameOf = (name: string | null) => name ?? t('home.someone');

/** "Pump 1 A, Pump 1 B": the nozzles a shift works. */
export function nozzlesOf(shift: ShiftState, nozzles: readonly NozzleState[]): string {
  return shift.nozzleIds
    .map((id) => nozzles.find((nozzle) => nozzle.id === id)?.label)
    .filter((label): label is string => Boolean(label))
    .join(', ');
}

/** "3 sales · ₦12,000.00", or that a totals shift enters its sales at close. */
export function takingsText(shift: ShiftState): string {
  if (shift.mode !== 'per_transaction') return t('shifts.totalsMode');
  const { count, amountKobo } = takings(shift);
  const amount = formatNaira(amountKobo);
  return count === 1 ? t('shifts.oneSale', { amount }) : t('shifts.sales', { count, amount });
}
