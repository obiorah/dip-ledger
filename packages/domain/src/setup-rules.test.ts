import { describe, expect, it } from 'vitest';
import { csvCell, parseCsv } from './csv.js';
import { calibrationProblems, parseCalibrationCsv, STARTER_CATEGORIES } from './setup-rules.js';

describe('calibration charts (SET-03)', () => {
  it('SET-03 reads dip and volume from CSV, with or without a heading', () => {
    const rows = [
      { dipMm: 0, volumeMilli: 0n },
      { dipMm: 100, volumeMilli: 1_250_500n },
      { dipMm: 200, volumeMilli: 3_000_000n },
    ];
    expect(parseCalibrationCsv('Dip mm,Litres\r\n0,0\r\n100,1250.5\r\n200,"3,000"\r\n')).toEqual({
      rows,
      problems: [],
    });
    expect(parseCalibrationCsv('0;0\n100;1250.5\n\n200;3000')).toEqual({ rows, problems: [] });
  });

  it('SET-03 refuses a chart that does not go up in both columns, by row and column', () => {
    expect(parseCalibrationCsv('Dip,Litres\n0,0\n100,500\n100,600\n200,600').problems).toEqual([
      { row: 4, column: 'Dip (mm)', message: 'The dip must be more than on the row above.' },
      { row: 5, column: 'Volume', message: 'The volume must be more than on the row above.' },
    ]);
  });

  it('SET-03 refuses a chart of fewer than 2 rows and cells that are not numbers', () => {
    expect(calibrationProblems([{ dipMm: 0, volumeMilli: 0n }])).toHaveLength(1);
    expect(parseCalibrationCsv('').problems).toHaveLength(1);
    expect(parseCalibrationCsv('0,0\n10.5,x\n20,5').problems).toEqual([
      { row: 2, column: 'Dip (mm)', message: 'Enter the dip in whole millimetres.' },
      { row: 2, column: 'Volume', message: 'Enter the volume as a number.' },
    ]);
  });
});

describe('CSV', () => {
  it('SET-08 reads quoted cells with commas, quotes and line breaks', () => {
    expect(parseCsv('\uFEFFa,"b, ""c""\nd",e\r\n1,,3')).toEqual([
      ['a', 'b, "c"\nd', 'e'],
      ['1', '', '3'],
    ]);
  });

  it('SET-12 writes cells a spreadsheet does not run as a formula', () => {
    expect(csvCell('=1+1')).toBe("'=1+1");
    expect(csvCell('1,250.50')).toBe('"1,250.50"');
  });
});

describe('starter categories (SET-09)', () => {
  it('SET-09 are lubricants with their grades and pack sizes, auto consumables and FMCG', () => {
    expect(STARTER_CATEGORIES.map((starter) => starter.name)).toEqual([
      'Lubricants',
      'Auto consumables',
      'FMCG',
    ]);
    const [lubricants] = STARTER_CATEGORIES;
    expect(lubricants!.grades).toContain('20W-50');
    expect(lubricants!.sizes).toEqual(['1L', '4L', '25L', '208L']);
  });
});
