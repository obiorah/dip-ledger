import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { color, font, radius, touchTarget } from './tokens.js';

const brand = (path: string) => new URL(`../../../docs/brand/${path}`, import.meta.url);
const json = JSON.parse(readFileSync(brand('tokens.json'), 'utf8')) as {
  color: Record<string, { value: string; use: string }>;
  font: Record<string, { family: string; weights: number[] }>;
  radius: Record<string, number>;
  touchTarget: Record<string, number>;
};

/** The --dl-* colour and radius variables a stylesheet sets. */
function variables(css: string): Record<string, string> {
  return Object.fromEntries(
    [...css.matchAll(/--dl-([a-z-]+):\s*([^;]+);/g)].map(([, name, value]) => [name!, value!]),
  );
}

describe('brand tokens', () => {
  it('NFR-16 tokens.ts holds exactly what docs/brand/tokens.json says', () => {
    expect(color).toEqual(
      Object.fromEntries(Object.entries(json.color).map(([name, { value }]) => [name, value])),
    );
    expect(font).toEqual(
      Object.fromEntries(
        Object.entries(json.font).map(([role, { family, weights }]) => [role, { family, weights }]),
      ),
    );
    expect(radius).toEqual(json.radius);
    expect(touchTarget).toEqual(json.touchTarget);
  });

  it.each([
    ['packages/ui', new URL('./tokens.css', import.meta.url)],
    ['docs/brand', brand('tokens.css')],
  ])('NFR-16 the %s stylesheet holds the same colours and radii', (_name, file) => {
    const css = variables(readFileSync(file, 'utf8'));
    for (const [name, value] of Object.entries(color))
      expect(css[name]?.toUpperCase(), name).toBe(value);
    for (const [name, value] of Object.entries(radius))
      expect(css[`radius-${name}`], name).toBe(`${value}px`);
    for (const { family } of Object.values(font))
      expect(Object.values(css).join(' ')).toContain(`'${family}'`);
  });

  it('NFR-16 every colour says what it is for', () => {
    for (const [name, { use }] of Object.entries(json.color)) expect(use, name).not.toBe('');
  });
});
