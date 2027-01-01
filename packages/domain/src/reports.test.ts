import { describe, expect, it } from 'vitest';
import type { RoleAssignment } from './permissions.js';
import {
  addPayments,
  formatShare,
  mayExportReport,
  mayOpenReport,
  paymentMix,
  reportCellText,
  reportDays,
  reportDecimal,
  shareOf,
} from './reports.js';

const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';
const as = (role: string, stationId: string | null) => ({ role, stationId }) as RoleAssignment;

describe('RPT-07 the payment mix', () => {
  it('RPT-07 gives each method its share of the total in hundredths of a percent, a half rounded up', () => {
    expect(paymentMix({ cashKobo: 950_000n, cardKobo: 950_000n, transferKobo: 950_000n })).toEqual({
      cashKobo: 950_000n,
      cardKobo: 950_000n,
      transferKobo: 950_000n,
      totalKobo: 2_850_000n,
      cashShare: 3333n,
      cardShare: 3333n,
      transferShare: 3333n,
    });
    // 1 of 8 is 12.5%: exactly 1250.
    expect(shareOf(1n, 8n)).toBe(1250n);
    // 2 of 3 is 66.666…%: 6667.
    expect(shareOf(2n, 3n)).toBe(6667n);
  });

  it('RPT-07 a day with no sales has no shares, not 0%', () => {
    const mix = paymentMix({ cashKobo: 0n, cardKobo: 0n, transferKobo: 0n });
    expect(mix.cashShare).toBeNull();
    expect(mix.totalKobo).toBe(0n);
  });

  it('RPT-07 the total line adds the amounts, and its shares come from the sums', () => {
    const total = addPayments([
      { cashKobo: 100n, cardKobo: 0n, transferKobo: 0n },
      { cashKobo: 0n, cardKobo: 300n, transferKobo: 0n },
    ]);
    expect(total).toEqual({ cashKobo: 100n, cardKobo: 300n, transferKobo: 0n });
    // Not the mean of 100% and 0%.
    expect(paymentMix(total).cashShare).toBe(2500n);
  });
});

describe('NFR-15 one description for the screen, Excel and PDF', () => {
  it('NFR-15 shows naira, litres and shares from their integers; null is "Not recorded"', () => {
    expect(reportCellText('naira', '123456789')).toBe('1,234,567.89');
    expect(reportCellText('quantity', '12345')).toBe('12.345');
    expect(reportCellText('quantity', '10000')).toBe('10.0');
    expect(reportCellText('share', '4250')).toBe('42.50%');
    expect(reportCellText('naira', null)).toBe('Not recorded');
    expect(reportCellText('text', '=SUM(A1)')).toBe('=SUM(A1)');
    expect(formatShare(-5n)).toBe('-0.05%');
  });

  it('RPT-12 gives a spreadsheet the exact decimal of the integer, never a float sum', () => {
    expect(reportDecimal('naira', '123456789')).toBe('1234567.89');
    expect(reportDecimal('naira', '5')).toBe('0.05');
    expect(reportDecimal('naira', '-150')).toBe('-1.5');
    expect(reportDecimal('naira', '100')).toBe('1');
    // 0.1 + 0.2 in floating point is 0.30000000000000004; from kobo it is exactly 0.3.
    expect(reportDecimal('naira', (10n + 20n).toString())).toBe('0.3');
    expect(reportDecimal('quantity', '1234567')).toBe('1234.567');
    expect(reportDecimal('share', '4250')).toBe('0.425');
    expect(reportDecimal('count', '7')).toBe('7');
    expect(reportDecimal('text', '7')).toBeNull();
    expect(reportDecimal('naira', null)).toBeNull();
  });

  it('RPT-07 lists the days of a period, both ends included, across a month end', () => {
    expect(reportDays('2027-01-30', '2027-02-02')).toEqual([
      '2027-01-30',
      '2027-01-31',
      '2027-02-01',
      '2027-02-02',
    ]);
    expect(reportDays('2027-01-02', '2027-01-01')).toEqual([]);
  });
});

describe('RPT-14 who opens and exports a report', () => {
  it('RPT-14 a station manager opens their own station only; owners and accountants every station', () => {
    const manager = [as('station_manager', S1)];
    expect(mayOpenReport(manager, 'cash', S1)).toBe(true);
    expect(mayOpenReport(manager, 'cash', S2)).toBe(false);
    expect(mayOpenReport(manager, 'cash', null)).toBe(true);
    for (const role of ['owner', 'accountant']) {
      expect(mayOpenReport([as(role, null)], 'cash', S2)).toBe(true);
    }
    expect(mayOpenReport([as('pump_attendant', S1)], 'cash', S1)).toBe(false);
  });

  it('RPT-14 a storekeeper opens stock reports only', () => {
    const storekeeper = [as('storekeeper', S1)];
    expect(mayOpenReport(storekeeper, 'stock', S1)).toBe(true);
    expect(mayOpenReport(storekeeper, 'cash', S1)).toBe(false);
    expect(mayOpenReport(storekeeper, 'cash', null)).toBe(false);
    // A storekeeper who also manages the station opens its cash reports as its manager.
    expect(mayOpenReport([...storekeeper, as('station_manager', S1)], 'cash', S1)).toBe(true);
  });

  it('RPT-12 every station together needs reports.company.export; a manager exports their own station', () => {
    const manager = [as('station_manager', S1)];
    expect(mayExportReport(manager, 'cash', S1)).toBe(true);
    expect(mayExportReport(manager, 'cash', null)).toBe(false);
    expect(mayExportReport(manager, 'cash', S2)).toBe(false);
    expect(mayExportReport([as('owner', null)], 'cash', null)).toBe(true);
    expect(mayExportReport([as('accountant', null)], 'cash', null)).toBe(true);
    expect(mayExportReport([as('storekeeper', S1)], 'stock', S1)).toBe(true);
    expect(mayExportReport([as('storekeeper', S1)], 'cash', S1)).toBe(false);
  });
});
