import { describe, expect, it } from 'vitest';
import {
  formatNaira,
  formatMeter,
  formatQuantity,
  formatVolume,
  lineAmountKobo,
  meterReadingToMl,
  parseNaira,
  parseQuantity,
} from './money.js';

describe('money and quantities (BR-NUM)', () => {
  it.each([
    ['₦1,250.50', '1,250.50', 125_050n],
    ['whole naira', '865', 86_500n],
    ['one kobo digit', '0.5', 50n],
    ['spaces around it', ' 1000000 ', 100_000_000n],
    // 2^53 kobo + 1: the first amount a JavaScript number would get wrong.
    ['beyond what a number holds', '90071992547409.93', 9_007_199_254_740_993n],
  ])('BR-NUM-01 reads naira as whole kobo: %s', (_name, typed, kobo) => {
    expect(parseNaira(typed)).toBe(kobo);
    expect(parseNaira(formatNaira(kobo))).toBe(kobo);
  });

  it.each(['', '.', '.5', '5.', '1.005', '-5', '+5', '1e3', '12,34', '1,2345', '₦5', 'NaN', '٣'])(
    'BR-NUM-01 refuses %j as an amount, rather than guessing',
    (typed) => expect(parseNaira(typed)).toBeNull(),
  );

  it('BR-NUM-01 keeps litres as millilitres and kg or scm as thousandths', () => {
    expect(parseQuantity('33.5')).toBe(33_500n);
    expect(parseQuantity('0.001')).toBe(1n);
    expect(parseQuantity('45,000')).toBe(45_000_000n);
    expect(parseQuantity('1.0005')).toBeNull();
  });

  it('BR-NUM-01 writes amounts and quantities without losing a digit', () => {
    expect(formatNaira(0n)).toBe('0.00');
    expect(formatNaira(5n)).toBe('0.05');
    expect(formatNaira(-125_050n)).toBe('-1,250.50');
    expect(formatNaira(123_456_789_00n)).toBe('123,456,789.00');
    expect(formatQuantity(33_500n)).toBe('33.5');
    expect(formatQuantity(45_000_000n)).toBe('45,000');
    expect(formatQuantity(-1n)).toBe('-0.001');
  });

  it.each([
    ['33.5 l at ₦865.00', 33_500n, 86_500n, 2_897_750n],
    // 0.005 l × ₦1.00 = 0.5 kobo exactly: half goes up.
    ['exactly half a kobo', 5n, 100n, 1n],
    ['just under half', 4_999n, 100_001n, 499_905n],
    ['below half goes down', 4n, 100n, 0n],
    ['12.345 l at ₦1,234.56', 12_345n, 123_456n, 1_524_064n],
    ['3 items at ₦4,500.00', 3_000n, 450_000n, 1_350_000n],
    ['a truck of 45,000 l at ₦1,050.01', 45_000_000n, 105_001n, 4_725_045_000n],
    ['nothing sold', 0n, 86_500n, 0n],
  ])('BR-NUM-02 amount = quantity × price, rounded half-up: %s', (_name, quantity, price, kobo) => {
    expect(lineAmountKobo(quantity, price)).toBe(kobo);
    // A reversing entry cancels it exactly.
    expect(lineAmountKobo(-quantity, price)).toBe(-kobo);
  });

  it('BR-NUM-02 rounds once per line, not per part of it', () => {
    // Ten draws of 0.005 l at ₦1.00 are 0.05 l: 5 kobo. Rounding each would give 10.
    expect(lineAmountKobo(50n, 100n)).toBe(5n);
    expect(10n * lineAmountKobo(5n, 100n)).toBe(10n);
  });

  it('BR-NUM-03 converts a meter reading of 2 decimal places to millilitres', () => {
    expect(meterReadingToMl('1234567.89')).toBe(1_234_567_890n);
    expect(meterReadingToMl('1234567.8')).toBe(1_234_567_800n);
    expect(meterReadingToMl('0.00')).toBe(0n);
    // 100.10 - 99.90 is 0.19999999999998863 with floating-point numbers.
    expect(meterReadingToMl('100.10')! - meterReadingToMl('99.90')!).toBe(200n);
  });

  it('BR-NUM-03 refuses a reading finer than the meter shows', () => {
    expect(meterReadingToMl('1234567.891')).toBeNull();
    expect(meterReadingToMl('abc')).toBeNull();
  });
});

describe('litres and meters on the redesigned screens', () => {
  it('BR-NUM-03 NFR-25 shows litres and meters to one decimal, never hiding a digit', () => {
    expect(formatVolume(1_480_000n)).toBe('1,480.0');
    expect(formatVolume(19_550n)).toBe('19.55');
    expect(formatVolume(0n)).toBe('0.0');
    expect(formatMeter('184220.00')).toBe('184,220.0');
    expect(formatMeter('1040.55')).toBe('1,040.55');
    expect(formatMeter('2000')).toBe('2,000.0');
  });
});
