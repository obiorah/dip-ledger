import { useEffect, useState } from 'react';
import type { ReceiptPrinter } from './printer';
import { TillPrinter } from './TillPrinter';
import type { TillSnapshot, TillStore } from './till-store';

/** SHF-15, POS-07: choosing the phone's printer from a shift report, for someone who does not use the till. */
export function PrinterScreen({
  store,
  ...rest
}: {
  store: TillStore;
  printer: ReceiptPrinter | null;
  cashierName: string;
  now: () => Date;
  fetchLogo: () => Promise<string | null>;
  onBack: () => void;
}) {
  const [kept, setKept] = useState<Pick<TillSnapshot, 'printer' | 'header'> | null>(null);
  useEffect(() => {
    let live = true;
    void store.printing?.().then((now) => live && setKept(now));
    return () => {
      live = false;
    };
  }, [store]);
  if (!kept) return null;
  return (
    <TillPrinter
      {...rest}
      choice={kept.printer}
      header={kept.header}
      onChoose={async (choice) => {
        await store.choosePrinter(choice);
        setKept({ ...kept, printer: choice });
      }}
    />
  );
}
