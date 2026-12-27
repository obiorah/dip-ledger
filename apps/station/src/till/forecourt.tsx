import { useEffect, useState, type ComponentProps } from 'react';
import { CloseShiftScreen } from '../screens/CloseShiftScreen';
import { NO_SHOP_TAKINGS, type ShopTakings } from './shop-takings';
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
