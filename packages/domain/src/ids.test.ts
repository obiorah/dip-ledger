import { describe, expect, it } from 'vitest';
import { isUuidV7, uuidv7, uuidv7Time } from './ids.js';

const ZEROS = new Uint8Array(10);
const ONES = new Uint8Array(10).fill(0xff);

describe('DEV-05 client-generated UUIDv7 ids', () => {
  it('DEV-05 matches the RFC 9562 worked example', () => {
    // RFC 9562 appendix A.6: 2022-02-22 19:22:22 UTC (0x017F22E279B0) gives 017f22e2-79b0-7cc3-98c4-dc0c0c07398f.
    const random = Uint8Array.from([0x0c, 0xc3, 0x18, 0xc4, 0xdc, 0x0c, 0x0c, 0x07, 0x39, 0x8f]);
    expect(uuidv7(0x017f22e279b0, random)).toBe('017f22e2-79b0-7cc3-98c4-dc0c0c07398f');
  });

  it('DEV-05 puts the version and variant bits in place whatever the random bytes', () => {
    expect(uuidv7(0, ZEROS)).toBe('00000000-0000-7000-8000-000000000000');
    expect(uuidv7(2 ** 48 - 1, ONES)).toBe('ffffffff-ffff-7fff-bfff-ffffffffffff');
    expect(isUuidV7(uuidv7(0, ZEROS))).toBe(true);
    expect(isUuidV7(uuidv7(2 ** 48 - 1, ONES))).toBe(true);
  });

  it('DEV-05 keeps the creation time, so later records sort after earlier ones', () => {
    const at = Date.UTC(2026, 11, 18, 9, 30);
    const earlier = uuidv7(at, ONES);
    const later = uuidv7(at + 1, ZEROS);
    expect(uuidv7Time(earlier)).toBe(at);
    expect(earlier < later).toBe(true);
  });

  it('DEV-05 refuses a time it cannot encode and too few random bytes', () => {
    expect(() => uuidv7(-1, ZEROS)).toThrow(RangeError);
    expect(() => uuidv7(2 ** 48, ZEROS)).toThrow(RangeError);
    expect(() => uuidv7(1.5, ZEROS)).toThrow(RangeError);
    expect(() => uuidv7(0, new Uint8Array(9))).toThrow(RangeError);
  });

  it('DEV-05 tells a UUIDv7 from a v4 or a made-up id', () => {
    expect(isUuidV7('0193f5d2-0000-4000-8000-000000000001')).toBe(false); // v4
    expect(isUuidV7('0193f5d2-0000-7000-c000-000000000001')).toBe(false); // wrong variant
    expect(isUuidV7('0193F5D2-0000-7000-8000-000000000001')).toBe(false); // upper case
    expect(isUuidV7('shift-1')).toBe(false);
    expect(isUuidV7('0193f5d2-0000-7000-8000-000000000001')).toBe(true);
  });
});
