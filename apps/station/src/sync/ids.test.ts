import { isUuidV7, uuidv7Time } from '@dip-ledger/domain';
import { requireOptionalNativeModule } from 'expo';
import { newId, SecureRandomUnavailableError } from './ids';
import { memoryLocalSync } from './local-sync';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
const nativeModule = jest.mocked(requireOptionalNativeModule);

describe('DEV-05 ids made on the device', () => {
  it('DEV-05 makes a UUIDv7 carrying the given time', () => {
    const at = Date.UTC(2026, 11, 18, 10, 0);
    const id = newId(at);
    expect(isUuidV7(id)).toBe(true);
    expect(uuidv7Time(id)).toBe(at);
  });

  it('DEV-05 never repeats an id, even within one millisecond', () => {
    const at = Date.UTC(2026, 11, 18, 10, 0);
    const ids = new Set(Array.from({ length: 5000 }, () => newId(at)));
    expect(ids.size).toBe(5000);
  });

  describe('without Web Crypto', () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    beforeEach(() => {
      Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
    });
    afterEach(() => {
      if (saved) Object.defineProperty(globalThis, 'crypto', saved);
      nativeModule.mockReset();
    });

    it('DEV-05 takes its random bytes from expo-crypto', () => {
      nativeModule.mockReturnValue({ getRandomValues: (bytes: Uint8Array) => bytes.fill(0xff) });
      const id = newId();
      expect(nativeModule).toHaveBeenCalledWith('ExpoCrypto');
      expect(isUuidV7(id)).toBe(true);
      expect(id.endsWith('ffffffffffff')).toBe(true);
    });

    it('DEV-05 refuses to create a record with no secure random source, and saves nothing', async () => {
      nativeModule.mockReturnValue(null);
      const weak = jest.spyOn(Math, 'random');
      const sync = memoryLocalSync();

      await expect(sync.save('pump_service_events', {}, 'user-1')).rejects.toThrow(
        'nothing was saved',
      );
      expect(() => newId()).toThrow(SecureRandomUnavailableError);
      expect(sync.saved).toEqual([]);
      expect(weak).not.toHaveBeenCalled();
      weak.mockRestore();
    });
  });
});
