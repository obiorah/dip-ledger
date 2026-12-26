import { devices, eq, martSales, sql, vatRates, type TenantTx } from '@dip-ledger/db';
import type { TillDeviceInfo } from '@dip-ledger/contracts';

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
