import { describe, expect, it } from 'vitest';
import { tillTotals, vatInclusiveKobo } from './mart.js';
import {
  RECEIPT_COLUMNS,
  receiptLayout,
  receiptPlainText,
  receiptTime,
  rowText,
  vatRateText,
  wrapText,
  type ReceiptData,
} from './receipt.js';

function sale(overrides: Partial<ReceiptData> = {}): ReceiptData {
  // Two Malta Guinness at ₦500 (standard VAT) and a loaf of bread at ₦1,200 (exempt), ₦100 off the sale.
  const totals = tillTotals(
    [
      { quantityMilli: 2000n, unitPriceKobo: 50_000n, lineDiscountKobo: 0n, vatStatus: 'standard' },
      { quantityMilli: 1000n, unitPriceKobo: 120_000n, lineDiscountKobo: 0n, vatStatus: 'exempt' },
    ],
    10_000n,
    750,
  );
  const [malta, bread] = totals.lines;
  return {
    businessName: 'Okafor Energy',
    address: '12 Aba Road, Port Harcourt',
    tin: '12345678-0001',
    stationName: 'Aba Road',
    receiptNo: 'SA1B2C3D-7-42',
    soldAt: new Date('2026-12-27T13:05:00Z'),
    cashierName: 'Ngozi Eze',
    items: [
      {
        name: 'Malta Guinness 33cl',
        unitName: 'bottle',
        quantityMilli: 2000n,
        unitPriceKobo: 50_000n,
        grossKobo: malta!.grossKobo,
        discountKobo: malta!.lineDiscountKobo + malta!.saleDiscountKobo,
        netKobo: malta!.netKobo,
        vatRateBp: malta!.vatRateBp,
        vatKobo: malta!.vatKobo,
      },
      {
        name: 'Bread',
        unitName: 'loaf',
        quantityMilli: 1000n,
        unitPriceKobo: 120_000n,
        grossKobo: bread!.grossKobo,
        discountKobo: bread!.lineDiscountKobo + bread!.saleDiscountKobo,
        netKobo: bread!.netKobo,
        vatRateBp: bread!.vatRateBp,
        vatKobo: bread!.vatKobo,
      },
    ],
    grossKobo: totals.grossKobo,
    discountKobo: totals.discountKobo,
    totalKobo: totals.totalKobo,
    vatKobo: totals.vatKobo,
    payments: [
      { method: 'cash', amountKobo: 150_000n, tenderedKobo: 200_000n },
      { method: 'card', amountKobo: totals.totalKobo - 150_000n },
    ],
    footer: 'Thank you for buying',
    ...overrides,
  };
}

const texts = (data: ReceiptData, columns = 32) =>
  receiptLayout(data, { columns, currency: 'code' }).map((line) => line.text);

describe('receipt layout (POS-07, POS-13)', () => {
  it('POS-07 a receipt has the business, station, cashier, items, VAT, payments and number', () => {
    const lines = texts(sale());
    expect(lines[0]).toBe('Okafor Energy');
    expect(lines).toContain('Aba Road');
    expect(lines).toContain('Receipt            SA1B2C3D-7-42');
    expect(lines).toContain('Date' + ' '.repeat(8) + '27 Dec 2026, 2:05 pm');
    expect(lines).toContain('Cashier                Ngozi Eze');
    expect(lines).toContain('Malta Guinness 33cl');
    expect(lines).toContain('  2 bottle x 500.00     1,000.00');
    expect(lines).toContain('Cash                NGN 1,500.00');
    expect(lines).toContain('  Tendered          NGN 2,000.00');
    expect(lines).toContain('Change                NGN 500.00');
    expect(lines).toContain('Card                  NGN 600.00');
    expect(lines).toContain('Thank you for buying');
    expect(lines[lines.length - 1]).toBe('Powered by Dip Ledger');
  });

  it('POS-13 BR-MRT-06 the VAT line is the VAT inside each standard line after its discount', () => {
    const data = sale();
    // The ₦100 sale discount is shared 1,000 : 1,200, so ₦45.45 comes off the Malta (largest remainder).
    const malta = data.items[0]!;
    expect(malta.discountKobo).toBe(4_545n);
    expect(malta.vatKobo).toBe(vatInclusiveKobo(100_000n - 4_545n, 750));
    expect(malta.vatKobo).toBe(6_660n);
    const lines = texts(data);
    expect(lines).toContain('VAT 7.5% included      NGN 66.60');
    expect(lines).toContain('  Discount                -45.45');
    expect(lines).toContain('TOTAL               NGN 2,100.00');
    expect(lines).toContain('Subtotal            NGN 2,200.00');
  });

  it('POS-13 BR-MRT-06 zero-rated and exempt items show no VAT', () => {
    const data = sale();
    const bread = data.items[1]!;
    const lines = texts({ ...data, items: [bread], vatKobo: 0n });
    expect(lines).toContain('VAT                     NGN 0.00');
    expect(lines.some((line) => line.includes('7.5%'))).toBe(false);
  });

  it('POS-07 an 80 mm receipt uses 48 columns and a 58 mm one 32', () => {
    expect(RECEIPT_COLUMNS[58]).toBe(32);
    expect(RECEIPT_COLUMNS[80]).toBe(48);
    for (const columns of [32, 48]) {
      for (const line of receiptLayout(sale(), { columns, currency: 'code' })) {
        expect(line.text.length).toBeLessThanOrEqual(line.large ? columns / 2 : columns);
      }
    }
    expect(texts(sale(), 48)).toContain(`Receipt${' '.repeat(28)}SA1B2C3D-7-42`);
  });

  it('POS-07 a printout writes NGN; an email may use the naira sign', () => {
    const printed = texts(sale());
    expect(printed.join('\n')).not.toContain('₦');
    const emailed = receiptLayout(sale(), { columns: 48, currency: 'symbol' }).map((l) => l.text);
    expect(emailed).toContain(`TOTAL${' '.repeat(34)}₦2,100.00`);
  });

  it('POS-07 a reprint says so', () => {
    expect(texts(sale({ reprint: true }))).toContain('REPRINT');
    expect(texts(sale())).not.toContain('REPRINT');
  });

  it('POS-07 a long item name wraps and keeps its amount at the right', () => {
    expect(rowText('A very long item name that cannot fit', '1,000.00', 32)).toEqual([
      'A very long item name that',
      'cannot fit              1,000.00',
    ]);
    expect(wrapText('Supercalifragilisticexpialidocious', 10)).toEqual([
      'Supercalif',
      'ragilistic',
      'expialidoc',
      'ious',
    ]);
  });

  it('POS-07 the email text centres what prints centred', () => {
    const text = receiptPlainText(receiptLayout(sale(), { columns: 32, currency: 'code' }), 32);
    expect(text.split('\n')[0]).toBe('         Okafor Energy');
    expect(text).toContain('\nReceipt            SA1B2C3D-7-42\n');
  });

  it('POS-06 a free item with fuel on its own prints the item, its promotion and a total of 0', () => {
    const lines = texts(
      sale({
        items: [
          {
            name: 'Bread',
            unitName: 'loaf',
            quantityMilli: 1000n,
            unitPriceKobo: 120_000n,
            grossKobo: 120_000n,
            discountKobo: 120_000n,
            netKobo: 0n,
            vatRateBp: 0,
            vatKobo: 0n,
            promotion: 'Bread with fuel',
          },
        ],
        grossKobo: 120_000n,
        discountKobo: 120_000n,
        totalKobo: 0n,
        vatKobo: 0n,
        payments: [],
      }),
    );
    expect(lines).toContain('Bread');
    expect(lines.some((line) => /^ {2}Bread with fuel/.test(line))).toBe(true);
    expect(lines.some((line) => /^TOTAL +NGN 0\.00$/.test(line))).toBe(true);
    expect(lines.some((line) => /^(Cash|Card|Transfer) /.test(line))).toBe(false);
  });

  it('POS-13 VAT rates and Lagos times are written as people read them', () => {
    expect(vatRateText(750)).toBe('7.5%');
    expect(vatRateText(1000)).toBe('10%');
    expect(vatRateText(1025)).toBe('10.25%');
    expect(receiptTime(new Date('2026-12-31T23:30:00Z'))).toBe('1 Jan 2027, 12:30 am');
    expect(receiptTime(new Date('2026-12-27T11:05:00Z'))).toBe('27 Dec 2026, 12:05 pm');
    expect(receiptTime(new Date('2026-12-27T13:05:00Z'))).toBe('27 Dec 2026, 2:05 pm');
  });
});
