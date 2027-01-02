import { create } from 'qrcode/lib/core/qrcode';
import { receiptQrBytes, scannedReceiptNo } from './receipt-qr';

/** What the paper shows: true for a black dot. */
function dots(bytes: Uint8Array): boolean[][] {
  expect([...bytes.slice(0, 4)]).toEqual([0x1d, 0x76, 0x30, 0]);
  const width = bytes[4]! + bytes[5]! * 256;
  const height = bytes[6]! + bytes[7]! * 256;
  expect(bytes).toHaveLength(8 + width * height);
  return Array.from({ length: height }, (_, y) =>
    Array.from(
      { length: width * 8 },
      (_, x) => (bytes[8 + y * width + (x >> 3)]! & (0x80 >> (x & 7))) !== 0,
    ),
  );
}

it.each([
  [58, 384],
  [80, 576],
] as const)(
  'POS-09 the QR code on %d mm paper is the receipt number, in the middle',
  (paper, across) => {
    const { modules } = create('IKJ-3-42', { errorCorrectionLevel: 'M' });
    const rows = dots(receiptQrBytes('IKJ-3-42', paper));
    const first = rows.findIndex((row) => row.includes(true));
    const left = rows[first]!.indexOf(true);
    const size = modules.size * 6;
    expect(Math.abs(left + size / 2 - across / 2)).toBeLessThanOrEqual(4);
    expect(rows[0]!.length).toBeLessThanOrEqual(across);
    for (let row = 0; row < modules.size; row += 1)
      for (let column = 0; column < modules.size; column += 1)
        expect(rows[first + row * 6 + 3]![left + column * 6 + 3]).toBe(
          modules.data[row * modules.size + column] === 1,
        );
    // White all round, as a reader needs.
    expect(first).toBe(24);
    expect(rows.slice(-24).flat().includes(true)).toBe(false);
  },
);

it('POS-09 the longest receipt number still fits 58 mm paper', () => {
  const rows = dots(receiptQrBytes('SA1B2C3D4E5F-999999999-9999999999', 58));
  expect(rows[0]!.length).toBeLessThanOrEqual(384);
});

it('POS-09 takes a receipt number from a code, and nothing else', () => {
  expect(scannedReceiptNo(' ikj-3-42\n')).toBe('IKJ-3-42');
  expect(scannedReceiptNo('SA1B2C3D-7-42')).toBe('SA1B2C3D-7-42');
  for (const other of ['https://example.com/a-b-c', 'DIPLEDGER:ABCD2345', '6151100000000', ''])
    expect(scannedReceiptNo(other)).toBeNull();
});
