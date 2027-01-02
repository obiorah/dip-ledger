import { receiptLayout, type ReceiptData } from '@dip-ledger/domain';
import { ESCPOS, printableText, receiptBytes } from './escpos';
import { base64ToBytes, bytesToBase64, printableReceipt } from './printer';
import { receiptEmail } from './receipt-data';
import { receiptQrBytes } from './receipt-qr';

const text = (bytes: Uint8Array | readonly number[]) => String.fromCharCode(...bytes);
const ascii = (words: string) => [...words].map((char) => char.charCodeAt(0));
/** A line as the paper shows it: without the ESC/POS commands in it. */
const printed = (line: string) =>
  // eslint-disable-next-line no-control-regex
  line.replace(/\x1b@|\x1b[tadE][\s\S]|\x1d![\s\S]|\x1dVB[\s\S]/g, '').replace(/[\x00-\x1f]/g, '');
const has = (bytes: Uint8Array, part: readonly number[]) => text(bytes).includes(text(part));

const sale: ReceiptData = {
  businessName: 'Ebuka Energy',
  stationName: 'Ikeja',
  receiptNo: 'IKJ-3-42',
  soldAt: new Date('2026-12-28T09:00:00Z'),
  cashierName: 'Adaèze Cashier',
  items: [
    {
      name: 'Eva water 75cl',
      unitName: 'bottle',
      quantityMilli: 2000n,
      unitPriceKobo: 350_00n,
      grossKobo: 700_00n,
      discountKobo: 0n,
      netKobo: 700_00n,
      vatRateBp: 750,
      vatKobo: 48_84n,
    },
  ],
  grossKobo: 700_00n,
  discountKobo: 0n,
  totalKobo: 700_00n,
  vatKobo: 48_84n,
  payments: [{ method: 'cash', amountKobo: 700_00n, tenderedKobo: 1_000_00n }],
};

describe('ESC/POS receipt bytes', () => {
  it('POS-07 a receipt starts with init and the ASCII code page and ends with a feed and a cut', () => {
    const bytes = receiptBytes([{ text: 'Hello', align: 'left' }]);
    expect([...bytes.slice(0, 5)]).toEqual([...ESCPOS.init, ...ESCPOS.codePage]);
    expect([...bytes.slice(-10)]).toEqual([...ESCPOS.alignLeft, ...ESCPOS.feed(4), ...ESCPOS.cut]);
    expect(text(bytes)).toContain('Hello\n');
  });

  it('POS-07 the business name is centred, bold and large, and switched back after', () => {
    const bytes = receiptBytes([
      { text: 'Ebuka Energy', align: 'center', bold: true, large: true },
      { text: 'Ikeja', align: 'center' },
    ]);
    const all = [
      ...ESCPOS.alignCentre,
      ...ESCPOS.boldOn,
      ...ESCPOS.large,
      ...ascii('Ebuka Energy'),
      ...ESCPOS.normal,
      ...ESCPOS.boldOff,
      0x0a,
      ...ascii('Ikeja'),
    ];
    expect(has(bytes, all)).toBe(true);
  });

  it('POS-07 the naira sign prints as N, accents are dropped and other characters keep their column', () => {
    expect(printableText('₦350 Adaèze — 2×')).toBe('N350 Adaeze ? 2?');
    expect(printableText('Water ok')).toHaveLength('Water ok'.length);
  });

  it('POS-07 the logo, when the printer has one, comes first and centred', () => {
    const logo = Uint8Array.from([0x1d, 0x76, 0x30, 0x00, 0x01, 0x00, 0x01, 0x00, 0xff]);
    const bytes = receiptBytes([{ text: 'Ebuka', align: 'center' }], { logo });
    expect([...bytes.slice(5, 8 + logo.length)]).toEqual([...ESCPOS.alignCentre, ...logo]);
  });

  it('POS-07 58 mm paper gets 32 columns and 80 mm 48, both in NGN, with the stored logo', () => {
    const logo = Uint8Array.from([1, 2, 3]);
    const narrow = printableReceipt(sale, {
      address: 'AA',
      name: 'XP-58',
      paper: 58,
      logo: bytesToBase64(logo),
    });
    const wide = printableReceipt(sale, { address: 'AA', name: 'XP-80', paper: 80, logo: null });
    // The words: the QR code after them is a picture (POS-09).
    const words = (bytes: Uint8Array) => text(bytes).split('\x1dv0')[0]!;
    const longest = (bytes: Uint8Array) =>
      Math.max(
        ...words(bytes)
          .split('\n')
          .map((line: string) => printed(line).length),
      );
    expect(longest(narrow)).toBeLessThanOrEqual(32);
    expect(longest(wide)).toBeLessThanOrEqual(48);
    expect(longest(wide)).toBeGreaterThan(32);
    expect(text(narrow)).toContain('NGN 700.00');
    expect(text(narrow)).not.toContain('₦');
    expect(text(narrow)).toContain('Adaeze Cashier');
    expect(has(narrow, [...ESCPOS.alignCentre, 1, 2, 3])).toBe(true);
    for (const [bytes, paper] of [
      [narrow, 58],
      [wide, 80],
    ] as const)
      expect(has(bytes, [...receiptQrBytes(sale.receiptNo, paper)])).toBe(true);
    // The printout says what the layout says, line for line.
    for (const line of receiptLayout(sale, { columns: 48, currency: 'code' }))
      expect(text(wide)).toContain(printableText(line.text));
  });

  it('POS-07 base64 goes both ways', () => {
    const bytes = Uint8Array.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
    expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
    expect(bytesToBase64(Uint8Array.from(ascii('Man')))).toBe('TWFu');
  });

  it('POS-13 an emailed receipt takes one trimmed address or none', () => {
    expect(receiptEmail('  ada@example.com ')).toBe('ada@example.com');
    expect(receiptEmail('   ')).toBeNull();
    expect(receiptEmail('ada@')).toBe(false);
  });
});
