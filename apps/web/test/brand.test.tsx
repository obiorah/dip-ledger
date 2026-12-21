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

const read = (...path: string[]) => readFileSync(join(__dirname, '..', ...path), 'utf8');

it('NFR-16 sets money, litres and meter readings in Plex Mono with tabular figures, right-aligned in tables', () => {
  expect(css).toMatch(/\.num \{[^}]*font-family: var\(--dl-font-figures\);[^}]*tabular-nums/);
  expect(css).toMatch(/td\.num,\s*th\.num \{\s*text-align: right;/);
  for (const page of ['shifts', 'shift-reports', 'prices', 'stations']) {
    const source = read('components', `${page}.tsx`);
    expect(source).not.toMatch(/<td>\{(naira|amount|quantity|formatQuantity|formatNaira)\(/);
    expect(source).toContain('className="num"');
  }
});

it('NFR-16 gives a variance its status colour beside its words', async () => {
  const { varianceText, varianceTone } = await import('../components/shifts');
  expect([varianceTone('-500000'), varianceText('-500000')]).toEqual([
    'short',
    'Short by ₦5,000.00',
  ]);
  expect([varianceTone('250000'), varianceText('250000')]).toEqual(['over', 'Over by ₦2,500.00']);
  expect([varianceTone('0'), varianceText('0')]).toEqual(['balanced', 'No difference']);
  for (const tone of ['short', 'over', 'balanced']) {
    expect(css).toContain(`.status.${tone} {\n  color: var(--dl-status-${tone});`);
  }
});

it('NFR-16 sign-in shows the by Brunze lockup at 200 px or more; the nav uses the plain logo', () => {
  const signIn = read('app', 'sign-in', 'page.tsx');
  expect(signIn).toContain('src="/brand/dipledger-lockup.svg"');
  expect(Number(/width=\{(\d+)\}/.exec(signIn)?.[1])).toBeGreaterThanOrEqual(200);
  expect(css).toMatch(/\.lockup \{[^}]*min-width: 200px;/);
  expect(read('components', 'BackOffice.tsx')).toContain('src="/brand/dipledger-logo.svg"');
  expect(read('public', 'brand', 'dipledger-lockup.svg')).toBe(
    readFileSync(
      join(__dirname, '..', '..', '..', 'docs', 'brand', 'logo', 'dipledger-lockup.svg'),
      'utf8',
    ),
  );
});

it('NFR-16 the admin console reads the same tokens and shows the plain logo', () => {
  const admin = readFileSync(join(__dirname, '..', '..', 'admin', 'app', 'globals.css'), 'utf8');
  expect(admin).toContain("@import '@dip-ledger/ui/tokens.css';");
  expect(admin.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
  expect(readFileSync(join(__dirname, '..', '..', 'admin', 'app', 'layout.tsx'), 'utf8')).toContain(
    'src="/brand/dipledger-logo.svg"',
  );
});
