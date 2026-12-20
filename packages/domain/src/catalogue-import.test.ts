import { describe, expect, it } from 'vitest';
import { checkCatalogueRows, itemKey, type ImportContext } from './catalogue-import.js';

const CONTEXT: ImportContext = {
  stations: [
    { id: 'st-1', code: 'IKJ' },
    { id: 'st-2', code: 'LEK' },
  ],
  customFields: [{ id: 'f-1', name: 'Shelf' }],
  skus: new Set(['OLD-1']),
  barcodes: new Set(['600000000001']),
  items: new Set([itemKey('Cola 50cl', 'Fizz')]),
  mayPrice: true,
};
const HEAD = [
  'Name *',
  'category',
  'Brand',
  'SKU',
  'Barcodes',
  'Base unit',
  'Pack units',
  'Variants',
  'VAT status',
  'Track expiry',
  'Reorder level: IKJ',
  'Shelf',
];

describe('catalogue import (SET-08)', () => {
  it('SET-08 reads a price in naira; someone who can’t set prices gets the row without it, flagged', () => {
    const rows = [
      ['Name', 'Base unit', 'Price (naira)'],
      ['Water', 'bottle', '1,250.50'],
      ['Bread', 'loaf', ''],
    ];
    const owner = checkCatalogueRows(rows, CONTEXT);
    expect(owner.items.map((item) => item.priceKobo)).toEqual([125050n, null]);
    expect(owner.unpriced).toEqual([]);
    const accountant = checkCatalogueRows(rows, { ...CONTEXT, mayPrice: false });
    expect(accountant.problems).toEqual([]);
    expect(accountant.items.map((item) => item.priceKobo)).toEqual([null, null]);
    expect(accountant.unpriced).toMatchObject([{ row: 2, column: 'Price (naira)' }]);
  });

  it('SET-08 a price that is not more than zero, or has part of a kobo, is a problem', () => {
    const prices = ['0', '-5', 'free', '10.555'];
    const { problems } = checkCatalogueRows(
      [
        ['Name', 'Base unit', 'Price (naira)'],
        ...prices.map((price, i) => [`W${i}`, 'bottle', price]),
      ],
      CONTEXT,
    );
    expect(problems.map(({ row, column }) => [row, column])).toEqual(
      prices.map((_, i) => [i + 2, 'Price (naira)']),
    );
  });

  it('SET-08 reads a clean row into an item', () => {
    const { items, problems } = checkCatalogueRows(
      [
        HEAD,
        [
          'Engine oil',
          'Lubricants',
          'Mobil',
          'OIL-1',
          '6001; 6002',
          'litre',
          'Can=4; Drum=208',
          'size=1L, grade=20W-50; color=Red',
          'zero rated',
          'yes',
          '12.5',
          'A3',
        ],
        ['', '', ''],
      ],
      CONTEXT,
    );
    expect(problems).toEqual([]);
    expect(items).toEqual([
      {
        name: 'Engine oil',
        category: 'Lubricants',
        brand: 'Mobil',
        sku: 'OIL-1',
        barcodes: ['6001', '6002'],
        unit: 'litre',
        packs: [
          { name: 'Can', factorMilli: 4000n },
          { name: 'Drum', factorMilli: 208_000n },
        ],
        variants: [
          { size: '1L', grade: '20W-50', colour: null },
          { size: null, grade: null, colour: 'Red' },
        ],
        vatStatus: 'zero_rated',
        trackExpiry: true,
        reorderLevels: [{ stationId: 'st-1', levelMilli: 12_500n }],
        customFields: { 'f-1': 'A3' },
        priceKobo: null,
      },
    ]);
  });

  it('SET-08 reports every problem by row and column', () => {
    const { problems } = checkCatalogueRows(
      [
        HEAD,
        ['', '', '', 'OLD-1', '600000000001', '', 'Carton', 'big', 'maybe', 'perhaps', '-1'],
        ['Bread', '', '', 'B-1', '5.9E+12', 'piece'],
        ['bread', '', '', 'B-1', '', 'piece', 'Piece=2'],
        ['Cola 50cl', '', 'fizz', '', '', 'bottle'],
      ],
      CONTEXT,
    );
    expect(problems.map((problem) => [problem.row, problem.column])).toEqual([
      [2, 'Name'],
      [2, 'Base unit'],
      [2, 'SKU'],
      [2, 'Barcodes'],
      [2, 'Pack units'],
      [2, 'Variants'],
      [2, 'VAT status'],
      [2, 'Track expiry'],
      [2, 'Reorder level: IKJ'],
      [3, 'Barcodes'],
      [4, 'Name'],
      [4, 'SKU'],
      [4, 'Pack units'],
      [5, 'Name'],
    ]);
    expect(problems.find((p) => p.row === 4 && p.column === 'Name')?.message).toBe(
      '"bread" is also on row 3.',
    );
  });

  it('SET-08 refuses unknown, repeated and missing columns, and an empty file', () => {
    const check = (...rows: string[][]) => checkCatalogueRows(rows, CONTEXT).problems;
    expect(check(['Name', 'Colour', 'name']).map((p) => p.column)).toEqual([
      'Colour',
      'name',
      'Base unit',
    ]);
    expect(check(['Name', 'Base unit'])).toEqual([
      { row: 2, column: 'Name', message: 'The file has no items.' },
    ]);
  });
});
