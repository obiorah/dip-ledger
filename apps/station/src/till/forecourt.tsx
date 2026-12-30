import { useEffect, useState, type ComponentProps } from 'react';
import { CloseShiftScreen } from '../screens/CloseShiftScreen';
import { NO_SHOP_TAKINGS, type ShopTakings } from './shop-takings';
import type { TillState, TillStore } from './till-store';
import type { LocalSync } from '../sync/local-sync';
import type { CountState } from '../sync/shifts';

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
}: Omit<
  ComponentProps<typeof CloseShiftScreen>,
  'martCashKobo' | 'martCardKobo' | 'martTransferKobo'
> & {
  till: TillStore | undefined;
}) {
  const shiftId = props.shift.id;
  const [shop, setShop] = useState<ShopTakings>(NO_SHOP_TAKINGS);
  useEffect(
    () =>
      till?.watch((snapshot) => {
        const open = { ...NO_SHOP_TAKINGS, cashKobo: forecourtCashOf(snapshot.tills, shiftId) };
        if (!till.shopTakings) return setShop(open);
        void till.shopTakings(shiftId).then(setShop, () => setShop(open));
      }),
    [till, shiftId],
  );
  return (
    <CloseShiftScreen
      {...props}
      martCashKobo={shop.cashKobo}
      martCardKobo={shop.cardKobo}
      martTransferKobo={shop.transferKobo}
    />
  );
}

/**
 * POS-12: a shift's count as this device has it now: the server's copy once it has come down, which
 * works the shop's cash out again, else what this device worked out. Undefined once the shift is gone.
 */
export function countOn(
  sync: Pick<LocalSync, 'watch'>,
  shiftId: string,
  countId: string,
): Promise<CountState | undefined> {
  return new Promise((resolve) => {
    // The first snapshot is enough; a watch may call back before it returns its stop.
    const watching: { done: boolean; stop?: () => void } = { done: false };
    watching.stop = sync.watch((snapshot) => {
      if (watching.done) return;
      watching.done = true;
      const shift = snapshot.shifts.find((each) => each.id === shiftId);
      resolve(shift?.counts.find((each) => each.id === countId));
      watching.stop?.();
    });
    if (watching.done) watching.stop();
  });
}
