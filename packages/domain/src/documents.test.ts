import { describe, expect, it } from 'vitest';
import {
  documentPath,
  hasRoomFor,
  looksLikeJpeg,
  MAX_PHOTO_BYTES,
  photoFit,
  storageLimitBytes,
} from './documents.js';

describe('NFR-22 document photos', () => {
  it('NFR-22 a photo is stored under its type, its record and its own id', () => {
    expect(
      documentPath(
        'terminal_summary',
        'A1B2C3D4-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-0000000000AA',
      ),
    ).toBe(
      'documents/terminal_summary/a1b2c3d4-0000-4000-8000-000000000001/00000000-0000-4000-8000-0000000000aa.jpg',
    );
  });

  it('NFR-22 storage_gb counts in bytes, per tenant, and unlimited stays unlimited', () => {
    expect(storageLimitBytes(5n)).toBe(5_000_000_000n);
    expect(storageLimitBytes(null)).toBeNull();
    // 5 GB with 4,999,800,000 bytes used: a 200 kB photo fits exactly, one byte more does not.
    expect(hasRoomFor(4_999_800_000n, 200_000n, 5n)).toBe(true);
    expect(hasRoomFor(4_999_800_001n, 200_000n, 5n)).toBe(false);
    expect(hasRoomFor(10n ** 15n, BigInt(MAX_PHOTO_BYTES), null)).toBe(true);
    expect(hasRoomFor(0n, 1n, 0n)).toBe(false);
  });

  it('NFR-22 only a JPEG file is taken as a photo', () => {
    expect(looksLikeJpeg(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(looksLikeJpeg(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
    expect(looksLikeJpeg(Uint8Array.from([0xff, 0xd8]))).toBe(false);
  });

  it('NFR-22 a photo is brought down to 1600 px on its longest side, keeping its shape', () => {
    expect(photoFit(4000, 3000)).toEqual({ width: 1600, height: 1200 });
    expect(photoFit(3000, 4000)).toEqual({ width: 1200, height: 1600 });
    expect(photoFit(1280, 720)).toEqual({ width: 1280, height: 720 });
  });
});
