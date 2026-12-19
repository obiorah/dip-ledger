import { isUuidV7, uuidv7Time } from '@dip-ledger/domain';
import { newId } from './ids';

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

  it('DEV-05 still makes ids without Web Crypto', () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
    try {
      expect(isUuidV7(newId())).toBe(true);
    } finally {
      if (saved) Object.defineProperty(globalThis, 'crypto', saved);
    }
  });
});
