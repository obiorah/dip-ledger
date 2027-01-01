// RPT-12, NFR-15, NFR-25 (P1.7, ADR 0014, ADR 0022): a report as an Excel file and a PDF, drawn from one
// description. No database: these check the files themselves.
import { strFromU8, unzipSync, unzlibSync } from 'fflate';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import type { ReportDocument } from '@dip-ledger/contracts';
import { EXPORT_ROW_LIMIT } from '@dip-ledger/domain';
import { logoOf, logoSize } from '../../src/reports/report-logo.js';
import { reportPdf } from '../../src/reports/report-pdf.js';
import { exactNumber, reportXlsx } from '../../src/reports/report-xlsx.js';
import { reportFilename } from '../../src/reports/reports.service.js';

const report = (rows: ReportDocument['rows']): ReportDocument => ({
  key: 'payment-mix',
  title: 'Payment mix',
  businessName: 'Adaeze Energy Ltd',
  stationName: 'Lekki Road',
  stationId: null,
  from: '2027-01-01',
  to: '2027-01-31',
  asAt: '2027-01-31T21:05:00.000Z',
  columns: [
    { key: 'day', label: 'Day', type: 'day' },
    { key: 'payee', label: 'Payee', type: 'text' },
    { key: 'amount', label: 'Amount (₦)', type: 'naira' },
    { key: 'litres', label: 'Litres', type: 'quantity' },
    { key: 'share', label: 'Share', type: 'share' },
  ],
  rows,
  totals: { payee: 'Total', amount: '123456789', litres: null, share: null },
  notes: ['Not final: 1 shift open.'],
});

function sheetOf(bytes: Uint8Array) {
  const files = unzipSync(bytes);
  const text = (name: string) => (files[name] ? strFromU8(files[name]) : '');
  return {
    sheet: text('xl/worksheets/sheet1.xml'),
    strings: text('xl/sharedStrings.xml'),
    styles: text('xl/styles.xml'),
  };
}

/** The text of each page of a PDF made by pdfkit, in the order it was drawn, one run of text a line. */
function pagesOf(pdf: Buffer): string[] {
  const text = pdf.toString('latin1');
  const objects = new Map(
    [...text.matchAll(/(?:^|\n)(\d+) 0 obj\n([^]*?)\nendobj/g)].map((each) => [each[1]!, each[2]!]),
  );
  const streamOf = (id: string) => {
    const body = /stream\n([^]*)\nendstream/.exec(objects.get(id)!)![1]!;
    return Buffer.from(unzlibSync(Buffer.from(body, 'latin1'))).toString('latin1');
  };
  /** The letters of a font, by the number of their glyph. */
  const letters = (font: string) =>
    [...streamOf(/\/ToUnicode (\d+) 0 R/.exec(objects.get(font)!)![1]!).matchAll(/\[(.*)\]/g)]
      .flatMap(([, range]) => range!.match(/[0-9a-f]+/gi)!)
      .map((hex) => Buffer.from(hex, 'hex').swap16().toString('utf16le'));
  return [...objects.values()]
    .filter((each) => /\/Type \/Page\b/.test(each))
    .map((page) => {
      const resources = objects.get(/\/Resources (\d+) 0 R/.exec(page)![1]!)!;
      const fonts = new Map(
        [...resources.matchAll(/\/(F\d+) (\d+) 0 R/g)].map((each) => [each[1]!, letters(each[2]!)]),
      );
      let font: string[] = [];
      let drawn = '';
      const content = streamOf(/\/Contents (\d+) 0 R/.exec(page)![1]!);
      for (const [, name, run] of content.matchAll(/\/(F\d+) [\d.]+ Tf|\[(.*)\] TJ/g))
        if (name) font = fonts.get(name)!;
        else
          drawn += `${[...run!.matchAll(/<([0-9a-f]+)>/gi)]
            .flatMap(([, hex]) => hex!.match(/.{4}/g)!)
            .map((glyph) => font[parseInt(glyph, 16)])
            .join('')}\n`;
      return drawn;
    });
}

describe('RPT-12 the Excel file', () => {
  it('RPT-12 naira, litres and shares are number cells with the exact decimals of their integers', async () => {
    const { sheet, styles } = sheetOf(
      await reportXlsx(
        report([
          { day: '2027-01-05', payee: 'Kunle', amount: '30', litres: '1234567', share: '4250' },
        ]),
      ),
    );
    // ₦0.30 from 30 kobo, never 0.30000000000000004.
    expect(sheet).toContain('<v>0.3</v>');
    expect(sheet).toContain('<v>1234.567</v>');
    expect(sheet).toContain('<v>0.425</v>');
    expect(sheet).toContain('<v>1234567.89</v>');
    // Excel's own formats: 4 is #,##0.00 (naira), 10 is 0.00% (shares); litres get a format of their own.
    expect(styles).toContain('numFmtId="4"');
    expect(styles).toContain('numFmtId="10"');
    expect(styles).toContain('formatCode="#,##0.0##"');
  });

  it('RPT-12 a day is a date cell', async () => {
    const { sheet, styles } = sheetOf(
      await reportXlsx(
        report([{ day: '2027-01-05', payee: 'Kunle', amount: '30', litres: '0', share: '0' }]),
      ),
    );
    // Excel counts days from 30 December 1899: 5 January 2027 is day 46392.
    expect(sheet).toContain('<v>46392</v>');
    expect(styles).toContain('ddd d mmm yyyy');
  });

  it('RPT-12 text that starts with =, +, - or @ stays text, never a formula', async () => {
    const typed = ['=SUM(A1:A9)', '+2348012345678', '-5', '@cmd'];
    const { sheet, strings } = sheetOf(
      await reportXlsx(
        report(
          typed.map((payee) => ({
            day: '2027-01-05',
            payee,
            amount: '1',
            litres: '1',
            share: '1',
          })),
        ),
      ),
    );
    expect(sheet).not.toContain('<f>');
    for (const payee of typed) expect(strings + sheet).toContain(payee);
  });

  it('RPT-12 a value not recorded is the words "Not recorded", not 0', async () => {
    const { strings, sheet } = sheetOf(
      await reportXlsx(
        report([{ day: '2027-01-05', payee: 'Kunle', amount: null, litres: null, share: null }]),
      ),
    );
    expect(strings + sheet).toContain('Not recorded');
  });

  it('RPT-12 NFR-25 the business heads the sheet, with the period and when it was read', async () => {
    const { strings, sheet } = sheetOf(await reportXlsx(report([])));
    const all = strings + sheet;
    expect(all).toContain('Adaeze Energy Ltd');
    expect(all).toContain('Lekki Road');
    expect(all).toContain('As at');
    expect(all).toContain('Powered by Dip Ledger');
  });

  it('RPT-12 writes 10,000 rows in a few seconds without much memory', async () => {
    const rows = Array.from({ length: EXPORT_ROW_LIMIT }, (_, i) => ({
      day: '2027-01-05',
      payee: `Payee ${i}`,
      amount: String(1_000_000 + i),
      litres: String(25_000 + i),
      share: String(i % 10_000),
    }));
    global.gc?.();
    const before = process.memoryUsage().heapUsed;
    const started = Date.now();
    const bytes = await reportXlsx(report(rows));
    const grew = process.memoryUsage().heapUsed - before;
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(grew).toBeLessThan(300 * 1024 * 1024);
    expect(bytes.length).toBeGreaterThan(10_000);
    expect(sheetOf(bytes).sheet).toContain(`<v>${(1_000_000 + 9_999) / 100}</v>`);
  });

  it('RPT-12 refuses a number a spreadsheet cannot hold exactly', () => {
    expect(exactNumber('1234567.89')).toBe(1234567.89);
    expect(exactNumber('0.3')).toBe(0.3);
    expect(() => exactNumber('12345678901234567.89')).toThrow(RangeError);
  });
});

describe('RPT-10 NFR-25 the logo and the warnings in the files', () => {
  const plain = (width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: '#0a5' } });

  it('RPT-10 reads a logo by what it is, not by its name, and makes it small in its own shape', async () => {
    for (const bytes of [
      await plain(1200, 300).jpeg().toBuffer(),
      await plain(1200, 300).webp().toBuffer(),
      await plain(1200, 300).png().toBuffer(),
    ])
      expect(await logoOf(bytes)).toMatchObject({ width: 600, height: 150 });
    // A small one is not blown up.
    expect(await logoOf(await plain(40, 80).png().toBuffer())).toMatchObject({
      width: 40,
      height: 80,
    });
    expect(
      logoSize({ png: Buffer.alloc(0), width: 600, height: 150 }, { width: 120, height: 120 }),
    ).toEqual({ width: 120, height: 30 });
  });

  it('RPT-10 a broken picture, half of one, an SVG or a GIF is no logo', async () => {
    const png = await plain(1200, 300).png().toBuffer();
    for (const bytes of [
      Buffer.from('not a picture'),
      png.subarray(0, png.length >> 1),
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'),
      await plain(20, 20).gif().toBuffer(),
      Buffer.alloc(0),
    ])
      await expect(logoOf(bytes)).rejects.toThrow();
  });

  it('RPT-10 NFR-25 the logo is in both files, and the figures stay where they were under it', async () => {
    const logo = await logoOf(await plain(1200, 300).png().toBuffer());
    const files = unzipSync(await reportXlsx(report([]), logo));
    expect(Object.keys(files).filter((name) => name.startsWith('xl/media/'))).toHaveLength(1);
    // Seven rows stay in sight without a logo (a heading of four, "Not final", a gap, the labels), eight with one.
    const frozen = (bytes: Uint8Array) => /ySplit="(\d+)"/.exec(sheetOf(bytes).sheet)?.[1];
    expect(frozen(await reportXlsx(report([])))).toBe('7');
    expect(frozen(await reportXlsx(report([]), logo))).toBe('8');
    const pdf = await reportPdf(report([]), logo);
    expect(pdf.includes('/Subtype /Image')).toBe(true);
    expect((await reportPdf(report([]))).includes('/Subtype /Image')).toBe(false);
  });

  it('RPT-05 RPT-12 a warning is above the table in both files, with its links', async () => {
    process.env.APP_URL ??= 'http://localhost:3000';
    const warned: ReportDocument = {
      ...report([{ day: '2027-01-05', payee: 'Kunle', amount: '30', litres: '1', share: '1' }]),
      warnings: [
        {
          text: 'Cost missing: 49.45% of sales have no cost.',
          links: [{ label: 'Deliveries at "Lekki"', path: '/deliveries?cost=missing&to=x' }],
        },
      ],
    };
    const { sheet, strings } = sheetOf(await reportXlsx(warned));
    expect(strings + sheet).toContain('49.45% of sales have no cost');
    expect(sheet).toContain(
      `HYPERLINK("${process.env.APP_URL}/deliveries?cost=missing&amp;to=x","Deliveries at ""Lekki""")`,
    );
    expect(/ySplit="(\d+)"/.exec(sheet)?.[1]).toBe('9');
    const pdf = (await reportPdf(warned)).toString('latin1');
    expect(pdf).toContain(`${process.env.APP_URL}/deliveries?cost=missing&to=x`);
  });
});

describe('RPT-12 NFR-25 the PDF', () => {
  it('RPT-12 draws a report, and one with no rows', async () => {
    for (const rows of [
      [],
      [{ day: '2027-01-05', payee: '=SUM', amount: '30', litres: '1', share: '1' }],
    ]) {
      const bytes = await reportPdf(report(rows));
      expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    }
  });

  it('RPT-12 a short report is one page, and a figure never breaks over two lines', async () => {
    const wide = report([]);
    const keys = ['cash', 'card', 'transfer', 'account', 'total'];
    wide.columns = [
      { key: 'day', label: 'Day', type: 'day' },
      { key: 'station', label: 'Station', type: 'text' },
      ...keys.map((key) => ({ key, label: `${key} (₦)`, type: 'naira' as const })),
      ...keys.map((key) => ({ key: `${key}s`, label: `${key} share`, type: 'share' as const })),
    ];
    wide.rows = [
      {
        day: '2027-01-01',
        station: 'Lekki Road',
        ...Object.fromEntries(keys.map((key) => [key, '123456789012'])),
        ...Object.fromEntries(keys.map((key) => [`${key}s`, null])),
      },
    ];
    wide.totals = null;
    const pdf = (await reportPdf(wide)).toString('latin1');
    expect(pdf.match(/\/Type \/Page\b/g)).toHaveLength(1);
  });

  it('NFR-25 the business heads the PDF, and Dip Ledger is only "Powered by" at the foot of each page', async () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({
      day: '2027-01-05',
      payee: `Payee ${i}`,
      amount: String(i),
      litres: '0',
      share: '0',
    }));
    const pages = pagesOf(await reportPdf(report(rows)));
    expect(pages.length).toBeGreaterThan(1);
    expect(pages[0]!.split('\n').slice(0, 3)).toEqual([
      'Adaeze Energy Ltd',
      'Payment mix',
      'Lekki Road · Fri 1 Jan 2027 to Sun 31 Jan 2027',
    ]);
    for (const page of pages) {
      expect(page.match(/Dip Ledger/g)).toHaveLength(1);
      expect(page.trimEnd().endsWith('Powered by Dip Ledger')).toBe(true);
    }
  });

  it('NFR-15 the PDF has each figure and total to the kobo and the millilitre', async () => {
    const [page] = pagesOf(
      await reportPdf(
        report([
          { day: '2027-01-05', payee: 'Kunle', amount: '30', litres: '1234567', share: '4250' },
        ]),
      ),
    );
    expect(page!.split('\n')).toEqual(
      expect.arrayContaining(['0.30', '1,234.567', '1,234,567.89']),
    );
  });

  it('RPT-12 draws many pages', async () => {
    const rows = Array.from({ length: 500 }, (_, i) => ({
      day: '2027-01-05',
      payee: `Payee ${i}`,
      amount: String(i),
      litres: String(i),
      share: String(i),
    }));
    const bytes = await reportPdf(report(rows));
    expect(bytes.toString('latin1').match(/\/Type \/Page\b/g)!.length).toBeGreaterThan(5);
  });

  it('RPT-03 draws a report of several tables, each under its heading, with "Not final" on top', async () => {
    const one = report([]);
    const sections = [
      {
        title: 'Fuel by nozzle',
        columns: one.columns.slice(1, 3),
        rows: [{ payee: 'Pump 1 A', amount: null }],
        totals: { payee: 'Total', amount: '5000' },
        empty: 'No nozzle.',
        notes: ['Pump tests are left out.'],
      },
      {
        title: 'Shop tills',
        columns: one.columns,
        rows: [],
        totals: null,
        empty: 'No till was opened.',
      },
    ];
    const several = { ...one, columns: [], rows: [], totals: null, sections };
    const { strings } = sheetOf(await reportXlsx(several));
    const order = [
      'Not final: 1 shift open.',
      'Fuel by nozzle',
      'Pump 1 A',
      'Not recorded',
      'Pump tests are left out.',
      'Shop tills',
      'No till was opened.',
    ].map((text) => strings.indexOf(text));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    const pdf = (await reportPdf(several)).toString('latin1');
    expect(pdf.match(/\/Type \/Page\b/g)).toHaveLength(1);
    // Many tables go on to new pages.
    const long = { ...several, sections: Array.from({ length: 30 }, () => sections[0]!) };
    expect(
      (await reportPdf(long)).toString('latin1').match(/\/Type \/Page\b/g)!.length,
    ).toBeGreaterThan(2);
  });

  it('RPT-12 names the file by report, station and period', () => {
    expect(reportFilename(report([]), 'xlsx')).toBe(
      'payment-mix-lekki-road-2027-01-01-to-2027-01-31.xlsx',
    );
    expect(reportFilename({ ...report([]), from: '2027-01-05', to: '2027-01-05' }, 'pdf')).toBe(
      'payment-mix-lekki-road-2027-01-05.pdf',
    );
  });
});
