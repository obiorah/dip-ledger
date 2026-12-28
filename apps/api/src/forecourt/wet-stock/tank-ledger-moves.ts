import { inArray, tankLedger, type TenantTx } from '@dip-ledger/db';

interface LedgerRow {
  reversesId: string | null;
  occurredAt: Date;
  tradingDay: string;
}

/**
 * BR-WET-02, BR-WET-06, BR-WET-07, SHF-17: a reversal counts at the time, and in the trading day, of the
 * entry it reverses, never at the moment of the correction. A reopened shift's earlier sales so leave the
 * same place they were counted in, and its corrected sales (posted at the shift's own times) take their
 * place: the average cost, the book stock and the reconciliation see one shift, not a sale and a refund on
 * either side of a later delivery or dip. The one place both the average cost and the tank alerts use.
 */
export async function asCounted<T extends LedgerRow>(
  tx: TenantTx,
  entries: readonly T[],
): Promise<T[]> {
  const reversedIds = [
    ...new Set(entries.flatMap(({ reversesId }) => (reversesId ? [reversesId] : []))),
  ];
  if (reversedIds.length === 0) return [...entries];
  const reversed = new Map(
    (
      await tx
        .select({
          id: tankLedger.id,
          occurredAt: tankLedger.occurredAt,
          tradingDay: tankLedger.tradingDay,
        })
        .from(tankLedger)
        .where(inArray(tankLedger.id, reversedIds))
    ).map((row) => [row.id, row]),
  );
  return entries.map((entry) => {
    const original = entry.reversesId ? reversed.get(entry.reversesId) : undefined;
    return original
      ? { ...entry, occurredAt: original.occurredAt, tradingDay: original.tradingDay }
      : entry;
  });
}
