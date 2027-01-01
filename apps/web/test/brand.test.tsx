import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { expect, it } from 'vitest';

const app = join(__dirname, '..', 'app');
const css = readFileSync(join(app, 'globals.css'), 'utf8');
const fonts = readFileSync(join(app, 'fonts.ts'), 'utf8');

it('NFR-16 takes every colour from the brand tokens, with no hex value of its own', () => {
  expect(css).toContain("@import '@dip-ledger/ui/tokens.css';");
  expect(css.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
});

it('NFR-25 sets text in the brand faces from files in this repo, with the naira sign', () => {
  expect(css).toContain('font-family: var(--dl-font-body)');
  expect(css).toContain('font-family: var(--dl-font-display)');
  // next/font/google needs Google at build and dev time; without it `next dev` falls back to Arial.
  expect(fonts).toContain("from 'next/font/local'");
  expect(fonts).not.toContain('next/font/google');
  expect(fonts).not.toMatch(/fonts\.googleapis|fonts\.gstatic/);
  for (const name of ['PlusJakartaSans', 'Inter', 'IBMPlexMono']) {
    expect(fonts).toContain(`const ${name} = localFont({`);
  }
  for (const variable of ['--font-display', '--font-body', '--font-figures']) {
    expect(fonts).toContain(`variable: '${variable}'`);
  }
  const files = [...fonts.matchAll(/'\.\/(fonts\/[a-z0-9-]+\.woff2)'/g)].map(([, file]) => file!);
  expect(files).toHaveLength(4);
  for (const file of files) {
    const characters = woff2Characters(readFileSync(join(app, file)));
    expect(characters.has(0x20a6), `${file} has ₦`).toBe(true);
    expect(characters.has(0x41), `${file} has A`).toBe(true);
  }
});

/** The characters a WOFF2 font maps (its cmap table, format 4 or 12), read without a font library. */
function woff2Characters(file: Buffer): Set<number> {
  expect(file.subarray(0, 4).toString('latin1')).toBe('wOF2');
  const tableCount = file.readUInt16BE(12);
  const compressedLength = file.readUInt32BE(20);
  let at = 48;
  const base128 = () => {
    let value = 0;
    for (;;) {
      const byte = file[at++]!;
      value = value * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) return value;
    }
  };
  const tables: { tag: number; offset: number; length: number }[] = [];
  let offset = 0;
  for (let i = 0; i < tableCount; i++) {
    const flags = file[at++]!;
    const tag = flags & 0x3f;
    if (tag === 0x3f) at += 4;
    const length = base128();
    const transform = flags >> 6;
    // glyf (10) and loca (11) are transformed unless the version bits are 3; others when non-zero.
    const transformed = tag === 10 || tag === 11 ? transform !== 3 : transform !== 0;
    const stored = transformed ? base128() : length;
    tables.push({ tag, offset, length });
    offset += stored;
  }
  const data = brotliDecompressSync(file.subarray(at, at + compressedLength));
  const cmapTable = tables.find((table) => table.tag === 0); // known tag 0 is 'cmap'
  expect(cmapTable).toBeDefined();
  const cmap = data.subarray(cmapTable!.offset, cmapTable!.offset + cmapTable!.length);
  const characters = new Set<number>();
  for (let i = 0; i < cmap.readUInt16BE(2); i++) {
    const sub = cmap.subarray(cmap.readUInt32BE(4 + i * 8 + 4));
    const format = sub.readUInt16BE(0);
    if (format === 4) {
      const segments = sub.readUInt16BE(6) / 2;
      for (let s = 0; s < segments; s++) {
        const end = sub.readUInt16BE(14 + s * 2);
        const start = sub.readUInt16BE(16 + segments * 2 + s * 2);
        for (let c = start; c <= end && c !== 0xffff; c++) characters.add(c);
      }
    } else if (format === 12) {
      for (let g = 0; g < sub.readUInt32BE(12); g++) {
        const start = sub.readUInt32BE(16 + g * 12);
        const end = sub.readUInt32BE(20 + g * 12);
        for (let c = start; c <= end; c++) characters.add(c);
      }
    }
  }
  return characters;
}

const read = (...path: string[]) => readFileSync(join(__dirname, '..', ...path), 'utf8');

it('NFR-16 sets money, litres and meter readings in Plex Mono with tabular figures, right-aligned in tables', () => {
  expect(css).toMatch(/\.num \{[^}]*font-family: var\(--dl-font-figures\);[^}]*tabular-nums/);
  expect(css).toMatch(/td\.num,\s*th\.num \{\s*text-align: right;/);
  // The shift figures moved from components/shifts.tsx to the shift panel (web redesign step 5).
  for (const page of ['shift-panel', 'shift-reports', 'prices', 'stations']) {
    const source = read('components', `${page}.tsx`);
    expect(source).not.toMatch(/<td>\{(naira|amount|quantity|formatQuantity|formatNaira)\(/);
    // A page on the shared table marks its figure columns, and DataTable gives their cells the num class.
    expect(source).toMatch(/className="num"|figure: true/);
  }
  expect(read('components', 'ui.tsx')).toContain("column.figure ? 'r num' : undefined");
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

it('NFR-16 NFR-18 a card with a list keeps its 8 px foot, and a wide table stays inside its card', () => {
  const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
  // The plain .card padding comes later in the file, so a card's own foot must weigh more than .card alone.
  expect(css).toMatch(/\n\.card\.needs \{\s*padding-bottom: 8px;/);
  expect(css).toMatch(/\n\.card\.inbox-card \{\s*max-width: 860px;\s*padding-bottom: 8px;/);
  expect(css).not.toMatch(/\n\.(needs|inbox-card) \{/);
  // A table that must scroll does so inside its card; its hidden column labels stay inside it too.
  expect(css).toMatch(/\n\.desk \{\s*position: relative;\s*overflow-x: auto;/);
});

it('NFR-16 a card holds its content 16 px under its title, with one rule for every card', () => {
  expect(css).toMatch(/\n\.card > \.card-head \{\s*margin-bottom: 16px;\s*\}/);
  expect(css).toMatch(/\n\.card > \.card-head:last-child \{\s*margin-bottom: 0;\s*\}/);
  // The two special rules of Limits and How customers paid are gone; How customers paid is a shared Card.
  expect(css).not.toMatch(/\.limits-card > \.card-head|\.pay-sub/);
  expect(read('components', 'home.tsx')).toContain(
    `<Card title={onDay('How customers paid', today)} sub="Closed and open shifts">`,
  );
});

it('NFR-16 a link in words is ink and underlined, never the browser blue', () => {
  expect(css).toMatch(
    /\na:not\(\[class\]\),\na:not\(\[class\]\):visited \{\s*color: var\(--dl-ink\);\s*font-weight: 600;\s*text-decoration: underline;/,
  );
  // Every link with a class is one of the styled kinds.
  const files = ['components', 'app'].flatMap((dir) => tsxFiles(join(__dirname, '..', dir)));
  const classes = new Set<string>();
  for (const file of files) {
    for (const match of readFileSync(file, 'utf8').matchAll(
      /<(?:Link|a)\b[^>]*?className=["{]`?([^"`}]+)/g,
    ))
      classes.add(match[1]!.trim());
  }
  for (const name of classes)
    expect(name).toMatch(/(^|\W)(btn|name-button|tap-row|nav|side-logo|topbar-logo)\b/);
});

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? tsxFiles(join(dir, entry.name))
      : entry.name.endsWith('.tsx')
        ? [join(dir, entry.name)]
        : [],
  );
}
