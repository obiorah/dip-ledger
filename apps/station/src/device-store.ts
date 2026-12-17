import * as SecureStore from 'expo-secure-store';
import { registeredDevice, type RegisteredDevice } from '@dip-ledger/contracts';

// DEV-01: the device's registration, kept in Android's keystore-backed secure storage, never in
// plain storage. Staff sessions are not kept: after a restart staff sign in again with their PIN.

export interface DeviceStore {
  load(): Promise<RegisteredDevice | null>;
  save(device: RegisteredDevice): Promise<void>;
  clear(): Promise<void>;
}

const KEY = 'dipledger.device';

export const secureDeviceStore: DeviceStore = {
  async load() {
    const raw = await SecureStore.getItemAsync(KEY);
    if (!raw) return null;
    try {
      const parsed = registeredDevice.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  },
  async save(device) {
    await SecureStore.setItemAsync(KEY, JSON.stringify(device));
  },
  async clear() {
    await SecureStore.deleteItemAsync(KEY);
  },
};

/** For tests and previews. */
export function memoryDeviceStore(initial: RegisteredDevice | null = null): DeviceStore {
  let current = initial;
  return {
    load: async () => current,
    save: async (device) => {
      current = device;
    },
    clear: async () => {
      current = null;
    },
  };
}
