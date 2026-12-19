import { deviceStatus } from '@dip-ledger/contracts';
import { APP_VERSION } from '../app-version';
import { readDeviceStatus } from './device-status';

const level = (value: number) => ({ getBatteryLevelAsync: async () => value });

describe('DEV-10 what the device reports at each sync', () => {
  it('DEV-10 reports the app version, battery and changes waiting to upload', async () => {
    const status = await readDeviceStatus(4, level(0.574));
    expect(status).toEqual({ appVersion: APP_VERSION, batteryPercent: 57, pendingUploads: 4 });
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(deviceStatus.safeParse(status).success).toBe(true);
  });

  it('DEV-10 still syncs when the battery level is unknown or cannot be read', async () => {
    const broken = { getBatteryLevelAsync: () => Promise.reject(new Error('no battery')) };
    for (const source of [null, level(-1), level(Number.NaN), broken]) {
      expect((await readDeviceStatus(0, source)).batteryPercent).toBeNull();
    }
  });
});
