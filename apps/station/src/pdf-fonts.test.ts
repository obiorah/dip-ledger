import { PDF_FONTS } from './pdf-fonts';

// The app has no Node types; the test runs in Node, so it borrows Node's Buffer and Brotli this way.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { brotliDecompressSync } = require('node:zlib') as {
  brotliDecompressSync: (data: Uint8Array) => Uint8Array;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Buffer } = require('node:buffer') as {
  Buffer: { from: (text: string, encoding: 'base64') => Uint8Array };
};

/** WOFF2's UIntBase128: 7 bits a byte, high bit set on all but the last. */
function base128(bytes: DataView, at: { offset: number }): number {
  let value = 0;
  for (let index = 0; index < 5; index++) {
    const byte = bytes.getUint8(at.offset++);
    value = value * 128 + (byte & 0x7f);
    if (!(byte & 0x80)) return value;
  }
  throw new Error('bad UIntBase128');
}

/** The glyph a WOFF2 font's character map gives a character, 0 when it has none (WOFF2 and cmap specs). */
function glyphFor(woff2: Uint8Array, codePoint: number): number {
  const head = new DataView(woff2.buffer, woff2.byteOffset, woff2.byteLength);
  expect(head.getUint32(0)).toBe(0x774f4632); // 'wOF2'
  const numTables = head.getUint16(12);
  const compressedLength = head.getUint32(20);
  const at = { offset: 48 };
  let cmap: { start: number; length: number } | null = null;
  let start = 0;
  for (let table = 0; table < numTables; table++) {
    const flags = head.getUint8(at.offset++);
    const tag = flags & 0x3f;
    if (tag === 63) at.offset += 4;
    const original = base128(head, at);
    const version = flags >> 6;
    const transformed = tag === 10 || tag === 11 ? version === 0 : version !== 0;
    const length = transformed ? base128(head, at) : original;
    if (tag === 0) cmap = { start, length };
    start += length;
  }
  const tables = brotliDecompressSync(woff2.subarray(at.offset, at.offset + compressedLength));
  const data = new DataView(tables.buffer, tables.byteOffset + cmap!.start, cmap!.length);
  for (let record = 0; record < data.getUint16(2); record++) {
    const sub = data.getUint32(4 + record * 8 + 4);
    const format = data.getUint16(sub);
    if (format === 12) {
      for (let group = 0; group < data.getUint32(sub + 12); group++) {
        const at12 = sub + 16 + group * 12;
        const [from, to, glyph] = [
          data.getUint32(at12),
          data.getUint32(at12 + 4),
          data.getUint32(at12 + 8),
        ];
        if (codePoint >= from && codePoint <= to) return glyph + codePoint - from;
      }
    } else if (format === 4) {
      const segments = data.getUint16(sub + 6) / 2;
      const ends = sub + 14;
      const starts = ends + segments * 2 + 2;
      const deltas = starts + segments * 2;
      const ranges = deltas + segments * 2;
      for (let segment = 0; segment < segments; segment++) {
        const end = data.getUint16(ends + segment * 2);
        const begin = data.getUint16(starts + segment * 2);
        if (codePoint < begin || codePoint > end) continue;
        const delta = data.getInt16(deltas + segment * 2);
        const range = data.getUint16(ranges + segment * 2);
        if (range === 0) return (codePoint + delta) & 0xffff;
        const glyph = data.getUint16(ranges + segment * 2 + range + (codePoint - begin) * 2);
        return glyph === 0 ? 0 : (glyph + delta) & 0xffff;
      }
    }
  }
  return 0;
}

describe('SHF-15 NFR-16 the faces embedded in the shared PDF', () => {
  const fonts = Object.entries(PDF_FONTS).map(
    ([key, base64]) => [key, Buffer.from(base64, 'base64')] as const,
  );

  it.each(fonts)('SHF-15 %s keeps the Naira sign, digits and the minus sign', (_key, woff2) => {
    for (const character of ['₦', '0', '9', ',', '.', '−', 'ọ']) {
      expect([character, glyphFor(woff2, character.codePointAt(0)!)]).not.toEqual([character, 0]);
    }
  });

  it('NFR-16 only the three weights the PDF uses, each subset small', () => {
    expect(Object.keys(PDF_FONTS)).toEqual(['display700', 'body400', 'figures500']);
    for (const [, woff2] of fonts) expect(woff2.length).toBeLessThan(25_000);
    // A character that was cut out maps to nothing, which shows the check above can fail.
    expect(glyphFor(fonts[1]![1], 'Ж'.codePointAt(0)!)).toBe(0);
  });
});
