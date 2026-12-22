// NFR-16: tests for the brand check (scripts/check-brand.mjs). Run by `pnpm lint:brand`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { compare, entryOf, findViolations, inScope, parseBaseline } from './check-brand.mjs';

const values = (text) => findViolations(text).map(({ kind, value }) => `${kind} ${value}`);

test('NFR-16 flags hex, functional and named colours in code, CSS and SVG', () => {
  assert.deepEqual(values(`const a = { color: '#0F1E3D', borderColor: "#fff" };`), [
    'colour #0f1e3d',
    'colour #fff',
  ]);
  assert.deepEqual(values('body{color:#0f1e3d;border:1px solid #dcd9cf}'), [
    'colour #0f1e3d',
    'colour #dcd9cf',
  ]);
  assert.deepEqual(values('a { background: rgba(0, 0, 0, 0.5); }'), ['colour rgba(0, 0, 0, 0.5)']);
  assert.deepEqual(values(`<rect fill="#F5A300" stroke="white"/>`), [
    'colour #f5a300',
    'colour white',
  ]);
  assert.deepEqual(values(`{ backgroundColor: 'red' }`), ['colour red']);
  assert.deepEqual(values('p { color: black; }'), ['colour black']);
});

test('NFR-16 flags font families that are not brand tokens', () => {
  assert.deepEqual(values('body{font-family:sans-serif;font-size:13px}'), ['font sans-serif']);
  assert.deepEqual(values(`<text font-family="Arial">x</text>`), ['font Arial']);
  assert.deepEqual(values(`const s = { fontFamily: 'monospace' };`), ['font monospace']);
  assert.deepEqual(values('button { font: 13px Georgia; }'), ['font 13px Georgia']);
});

test('NFR-16 lets token references, neutral values, comments and prose through', () => {
  const clean = [
    'body { font-family: var(--dl-font-body); color: var(--dl-ink); }',
    'input { font: inherit; font-family: inherit; }',
    `const s = { fontFamily: FACES.body400, color: color.ink, backgroundColor: 'transparent' };`,
    '// See PR #123 and #abc for the history.',
    '/* old value #ff0000 */',
    `const html = '&#39;';`,
    'const message = `Write e.g. size=1L, colour=Red.`;',
    `const url = 'https://example.com/#section';`,
  ].join('\n');
  assert.deepEqual(values(clean), []);
});

test('NFR-16 reports the line of each finding', () => {
  assert.deepEqual(
    findViolations('a\nb { color: #123456 }\n').map((v) => v.line),
    [2],
  );
});

test('NFR-16 the baseline allows each listed occurrence once and reports stale lines', () => {
  const finding = (value) => {
    const v = { kind: 'colour', value };
    return { ...v, entry: entryOf('a.ts', v) };
  };
  const baseline = parseBaseline(
    ['# a comment', '', 'a.ts\tcolour\t#fff', 'a.ts\tcolour\t#fff', 'a.ts\tcolour\t#000'].join(
      '\n',
    ),
  );
  const { fresh, stale } = compare(
    [finding('#fff'), finding('#fff'), finding('#fff'), finding('#123')],
    baseline,
  );
  assert.deepEqual(
    fresh.map((f) => f.value),
    ['#fff', '#123'],
  );
  assert.deepEqual(stale, ['a.ts\tcolour\t#000']);
});

test('NFR-16 scope: the tokens package, brand docs and tests are out; apps and other packages are in', () => {
  assert.equal(inScope('packages/ui/src/tokens.ts'), false);
  assert.equal(inScope('docs/brand/tokens.css'), false);
  assert.equal(inScope('apps/web/test/brand.test.tsx'), false);
  assert.equal(inScope('apps/station/src/type.test.ts'), false);
  assert.equal(inScope('apps/web/.next/static/chunks/x.css'), false);
  assert.equal(inScope('apps/station/src/report-pdf.ts'), true);
  assert.equal(inScope('apps/station/app.json'), true);
  assert.equal(inScope('apps/web/app/icon.svg'), true);
  assert.equal(inScope('packages/domain/src/csv.ts'), true);
});

const SCRIPT = fileURLToPath(new URL('./check-brand.mjs', import.meta.url));
const run = (folder, env = {}) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT], {
    cwd: fileURLToPath(new URL(folder, new URL('../', import.meta.url))),
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  return { status, output: `${stdout}${stderr}`.trim() };
};

test('NFR-16 run from a subfolder, the check covers the whole repository and the same baseline', () => {
  const fromRoot = run('./');
  const fromSubfolder = run('apps/station/src/');
  assert.equal(fromSubfolder.status, fromRoot.status);
  assert.equal(fromSubfolder.output, fromRoot.output);
  assert.match(fromRoot.output, /\((\d{3,}) file\(s\) checked/);
});

test('NFR-16 a missing baseline file fails the check instead of allowing nothing silently', () => {
  const { status, output } = run('apps/web/', {
    BRAND_CHECK_BASELINE: 'docs/brand/no-such-baseline.txt',
  });
  assert.equal(status, 1);
  assert.match(output, /docs\/brand\/no-such-baseline\.txt is missing/);
});
