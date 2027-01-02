import {
  alias,
  and,
  devices,
  eq,
  isNull,
  martSales,
  products,
  sql,
  vatRates,
  type TenantTx,
} from '@dip-ledger/db';
import type { SyncToken, TillDeviceInfo } from '@dip-ledger/contracts';

/**
 * POS-08, BR-MRT-06: what the sync token tells a device about its till. Undefined while the device has
 * no code (it always has one: a trigger gives it when it registers).
 */
export async function tillDeviceInfo(
  tx: TenantTx,
  deviceId: string,
): Promise<TillDeviceInfo | undefined> {
  const [device] = await tx
    .select({ code: devices.code })
    .from(devices)
    .where(eq(devices.id, deviceId));
  if (!device?.code) return undefined;
  const [last] = await tx
    .select({ seq: sql<number | null>`max(${martSales.receiptSeq})` })
    .from(martSales)
    .where(eq(martSales.deviceId, deviceId));
  const rates = await tx
    .select({ rateBp: vatRates.rateBp, effectiveAt: vatRates.effectiveAt })
    .from(vatRates);
  return {
    deviceCode: device.code,
    lastReceiptSeq: last?.seq === null || last?.seq === undefined ? null : Number(last.seq),
    vatRates: rates.map((rate) => ({
      rateBp: rate.rateBp,
      effectiveAt: rate.effectiveAt.toISOString(),
    })),
  };
}

/**
 * BR-MRT-03: the drum items and what each turns into when it is opened, for the phone to keep. In the token, as the
 * sync rules send a fixed list of an item's columns.
 */
export async function drumsToOpen(tx: TenantTx): Promise<NonNullable<SyncToken['drums']>> {
  const into = alias(products, 'into_item');
  const rows = await tx
    .select({
      productId: products.id,
      intoProductId: into.id,
      litresMilli: products.opensIntoMilli,
    })
    .from(products)
    .innerJoin(into, and(eq(into.tenantId, products.tenantId), eq(into.id, products.opensIntoId)))
    .where(and(isNull(products.archivedAt), isNull(into.archivedAt)));
  return rows.map((row) => ({ ...row, litresMilli: String(row.litresMilli) }));
}
