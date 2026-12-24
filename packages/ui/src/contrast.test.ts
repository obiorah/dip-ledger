import { describe, expect, it } from 'vitest';
import { contrastRatio } from './contrast.js';
import { color, type ColorName } from './tokens.js';

/** Every text colour on every background the apps put it on. */
const BOTH: [ColorName, ColorName, string][] = [
  ['ink', 'paper', 'body text on the web page'],
  ['slate', 'paper', 'secondary text on the web page'],
  ['amber-text', 'paper', 'amber-family text on the web page'],
  ['status-over', 'paper', 'an over figure on the web page'],
  ['status-short', 'paper', 'a short figure on the web page'],
  ['status-balanced', 'paper', 'a balanced figure on the web page'],
  ['surface', 'ink', 'an ink button (web primary)'],
  ['slate-on-ink', 'ink', 'secondary text on ink, the splash'],
  ['ink', 'balanced-tint', 'a selected row on the web'],
  ['slate', 'balanced-tint', 'secondary text in a selected row'],
  ['surface', 'status-over', 'a destructive button'],
  ['surface', 'status-short', 'a short badge'],
  ['surface', 'status-balanced', 'a balanced badge'],
  ['slate', 'line', 'a disabled button'],
  ['amber-text', 'surface', 'amber-family text on a card'],
  ['status-over', 'surface', 'an over figure on a card'],
  ['status-short', 'surface', 'a short figure on a card'],
  ['status-balanced', 'surface', 'a balanced figure on a card'],
  ['ink', 'amber-tint', 'a notice banner'],
  ['slate', 'amber-tint', 'secondary text in a notice banner'],
  ['amber-text', 'amber-tint', 'amber-family text in a notice banner'],
  ['ink', 'ink-tint', 'the "Open" chip (web)'],
  ['status-over', 'over-tint', 'the late sync mark (web)'],
  ['status-balanced', 'balanced-tint', 'the "Closed" and "No difference" chips (web)'],
  ['amber-text', 'amber-tint', 'a "Waiting" chip and the menu count (web)'],
];

/** WCAG 1.4.11: the edge of a button or field needs 3:1 against what is around it. */
const EDGES: [ColorName, ColorName, string][] = [
  ['line-strong', 'surface', 'the border of a button or field on a card'],
  ['line-strong', 'paper', 'the border of a button or field on the page'],
];

/** NFR-16: the station app is read in full sun, so its body text and primary buttons need 7:1. */
const STATION: [ColorName, ColorName, string][] = [
  ['ink', 'surface', 'body text and headings'],
  ['slate', 'surface', 'secondary text'],
  ['ink', 'amber', 'the amber primary button'],
  ['ink', 'amber-tint', 'text in a notice banner'],
];

const ratio = (text: ColorName, background: ColorName) =>
  contrastRatio(color[text], color[background]);

describe('contrast', () => {
  it('NFR-16 measures the WCAG ratio', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(contrastRatio('#FFFFFF', '#FFFFFF')).toBe(1);
    expect(ratio('ink', 'amber')).toBeCloseTo(ratio('amber', 'ink'), 10);
  });

  it.each([...BOTH, ...STATION])('NFR-16 %s on %s is at least 4.5:1 (%s)', (text, background) => {
    expect(ratio(text, background)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(STATION)('NFR-16 station app: %s on %s is at least 7:1 (%s)', (text, background) => {
    expect(ratio(text, background)).toBeGreaterThanOrEqual(7);
  });

  it.each(EDGES)('NFR-25 %s on %s is at least 3:1 (%s)', (edge, background) => {
    expect(ratio(edge, background)).toBeGreaterThanOrEqual(3);
  });

  it('NFR-25 the new web tints match the ratios the design pack states', () => {
    expect(ratio('ink', 'ink-tint')).toBeCloseTo(13.7, 1);
    expect(ratio('status-over', 'over-tint')).toBeCloseTo(5.5, 1);
    expect(ratio('line-strong', 'surface')).toBeCloseTo(3.5, 1);
    // README section 4 says 3.2; the exact figure is 3.15, still above the 3:1 that NFR-25 asks of a border.
    expect(ratio('line-strong', 'paper')).toBeCloseTo(3.15, 2);
  });

  it('NFR-16 amber is never text on a light background', () => {
    expect(ratio('amber', 'surface')).toBeLessThan(4.5);
    expect(ratio('amber', 'paper')).toBeLessThan(4.5);
  });
});
