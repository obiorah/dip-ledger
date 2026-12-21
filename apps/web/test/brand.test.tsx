import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const app = join(__dirname, '..', 'app');
const css = readFileSync(join(app, 'globals.css'), 'utf8');
const fonts = readFileSync(join(app, 'fonts.ts'), 'utf8');

it('NFR-16 takes every colour from the brand tokens, with no hex value of its own', () => {
  expect(css).toContain("@import '@dip-ledger/ui/tokens.css';");
  expect(css.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
});

it('NFR-16 sets text in the brand faces, self-hosted by next/font with the naira sign', () => {
  expect(css).toContain('font-family: var(--dl-font-body)');
  expect(css).toContain('font-family: var(--dl-font-display)');
  for (const face of ['Plus_Jakarta_Sans', 'Inter', 'IBM_Plex_Mono']) {
    expect(fonts).toContain(`${face}({`);
  }
  // Google's latin-ext subset is the one that carries U+20A6 (₦).
  expect(fonts.match(/'latin-ext'/g)).toHaveLength(3);
  expect(fonts).not.toMatch(/fonts\.googleapis|fonts\.gstatic/);
});
