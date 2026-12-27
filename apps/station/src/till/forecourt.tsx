import { useEffect, useState, type ComponentProps } from 'react';
import { CloseShiftScreen } from '../screens/CloseShiftScreen';
import type { TillState, TillStore } from './till-store';

// POS-12: what the shift screens need of the forecourt till, kept here so they add only a line or two.

/** POS-12, BR-SHF-06: the cash the shift's forecourt sales took, voided sales left out. */
export function forecourtCashOf(tills: readonly TillState[], shiftId: string): bigint {
  return tills
    .filter((till) => till.shiftId === shiftId)
    .reduce((sum, till) => sum + till.takings.cashKobo, 0n);
}

/** POS-12: the shift's closing, with the cash of its forecourt sales as the till's tables say it. */
export function ForecourtCloseShift({
  till,
  ...props
}: Omit<ComponentProps<typeof CloseShiftScreen>, 'martCashKobo'> & {
  till: TillStore | undefined;
}) {
  const shiftId = props.shift.id;
  const [martCashKobo, setMartCashKobo] = useState(0n);
  useEffect(
    () => till?.watch((snapshot) => setMartCashKobo(forecourtCashOf(snapshot.tills, shiftId))),
    [till, shiftId],
  );
  return <CloseShiftScreen {...props} martCashKobo={martCashKobo} />;
}
