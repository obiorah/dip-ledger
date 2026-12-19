import { requireOptionalNativeModule } from 'expo';
import type { DeviceStatus } from '@dip-ledger/contracts';
import { expo } from '../../app.json';

// DEV-10: what the device reports about itself at every sync, for the web Devices page.

/** The APK's version: updates come as a new APK (DEV-12), so it is the version in app.json. */
export const APP_VERSION = expo.version;

/**
 * expo-battery's native part, or null in an APK built before it was added. Importing the package
 * itself would crash such a build.
 */
const battery = requireOptionalNativeModule<{ getBatteryLevelAsync(): Promise<number> }>(
  'ExpoBattery',
);

export async function readDeviceStatus(
  pendingUploads: number,
  source: { getBatteryLevelAsync(): Promise<number> } | null = battery,
): Promise<DeviceStatus> {
  return { appVersion: APP_VERSION, batteryPercent: await batteryPercent(source), pendingUploads };
}

/** Android answers 0 to 1, or -1 when it cannot tell. Never holds up a sync. */
async function batteryPercent(
  source: { getBatteryLevelAsync(): Promise<number> } | null,
): Promise<number | null> {
  try {
    const level = await source?.getBatteryLevelAsync();
    if (level === undefined || !(level >= 0 && level <= 1)) return null;
    return Math.round(level * 100);
  } catch {
    return null;
  }
}
