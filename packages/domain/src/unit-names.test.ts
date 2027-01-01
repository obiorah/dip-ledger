import { describe, expect, it } from 'vitest';
import { pluralUnitName, quantityWithUnit, unitNameFor } from './unit-names.js';

describe('unit names with a quantity', () => {
  it('INV-03 says 1 piece and 3 pieces', () => {
    expect(quantityWithUnit(1_000n, 'piece')).toBe('1 piece');
    expect(quantityWithUnit(3_000n, 'piece')).toBe('3 pieces');
    expect(quantityWithUnit(0n, 'piece')).toBe('0 pieces');
    expect(quantityWithUnit(1_500n, 'carton')).toBe('1.5 cartons');
    expect(quantityWithUnit(-1_000n, 'box')).toBe('-1 box');
    expect(quantityWithUnit(-2_000n, 'box')).toBe('-2 boxes');
  });

  it('INV-03 keeps the case the business typed', () => {
    expect(unitNameFor(12_000n, 'Carton')).toBe('Cartons');
    expect(unitNameFor(12_000n, 'CRATE')).toBe('CRATES');
    expect(unitNameFor(2_000n, 'Loaf')).toBe('Loaves');
  });

  it('INV-03 leaves a unit name it does not know, or one already plural, as typed', () => {
    expect(quantityWithUnit(5_000n, 'kg')).toBe('5 kg');
    expect(quantityWithUnit(5_000n, '50cl pet')).toBe('5 50cl pet');
    expect(pluralUnitName('pieces')).toBe('pieces');
    expect(pluralUnitName('Paint 4L')).toBe('Paint 4L');
  });
});
