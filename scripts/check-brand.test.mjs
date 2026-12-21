// NFR-16: tests for the brand check (scripts/check-brand.mjs). Run by `pnpm lint:brand`.
import assert from 'node:assert/strict';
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
