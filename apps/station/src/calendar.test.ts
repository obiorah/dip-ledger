import { tradingDayOf } from '@dip-ledger/domain';
import { addDays, addMonths, dayTitle, monthTitle, monthWeeks, shortDay } from './calendar';

describe('SHF-15 the day picker calendar (station redesign)', () => {
  it('SHF-15 the week starts on Monday, with empty cells around the month', () => {
    // 1 December 2026 is a Tuesday.
    const weeks = monthWeeks('2026-12');
    expect(weeks[0]).toEqual([
      null,
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
      '2026-12-06',
    ]);
    expect(weeks.at(-1)).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      null,
      null,
      null,
    ]);
    expect(weeks.flat().filter(Boolean)).toHaveLength(31);
    // February 2027 starts on a Monday and fills four weeks exactly.
    expect(monthWeeks('2027-02')).toHaveLength(4);
    expect(monthWeeks('2027-02')[0]![0]).toBe('2027-02-01');
  });

  it('SHF-15 a month back and across a year', () => {
    expect(addMonths('2026-12', -1)).toBe('2026-11');
    expect(addMonths('2027-01', -1)).toBe('2026-12');
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(monthTitle('2027-01')).toBe('January 2027');
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
    expect(addDays('2026-12-19', -30)).toBe('2026-11-19');
  });

  it('SHF-15 names the day in full, with the year only when it is not this year', () => {
    expect(dayTitle('2026-12-15', '2026-12-19')).toBe('Tuesday 15 December');
    expect(dayTitle('2026-12-31', '2027-01-02')).toBe('Thursday 31 December 2026');
    expect(shortDay('2026-12-15')).toBe('15 Dec');
  });

  it('SHF-15 a trading day that starts at 6 am: 5:30 am on New Year’s Day is still the last day of the year', () => {
    // 04:30 UTC is 5:30 am in Lagos.
    expect(tradingDayOf(new Date('2027-01-01T04:30:00Z'), '06:00')).toBe('2026-12-31');
    expect(tradingDayOf(new Date('2027-01-01T05:00:00Z'), '06:00')).toBe('2027-01-01');
  });
});
