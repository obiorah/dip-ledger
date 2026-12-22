// NFR-16: colours and type faces come only from the brand tokens package, @dip-ledger/ui (packages/ui, built from
// docs/brand/tokens.json). This check fails on a hardcoded colour value or font-family anywhere else.
//
// Existing offenders are listed in docs/brand/brand-check-baseline.txt, one line per occurrence, so the rule
// blocks new ones today while the old ones are burned down. A baseline line that no longer matches anything
// also fails the check: delete it (or run with --prune) so the list only ever shrinks.
//
//   node scripts/check-brand.mjs           check (run by `pnpm lint`)
//   node scripts/check-brand.mjs --prune   drop baseline lines that no longer match
//   node scripts/check-brand.mjs --print   print every current finding in baseline format

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BASELINE = 'docs/brand/brand-check-baseline.txt';
/** Tests point this at another file; everyone else uses BASELINE. */
const baselinePath = () => process.env.BRAND_CHECK_BASELINE || BASELINE;
/** The repository root, found from this file, so the check is the same from any folder. */
export const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Where the brand lives: the tokens package and the brand docs (tokens.json, the logo files). */
const BRAND_HOMES = [/^packages\/ui\//, /^docs\//];
/** Tests assert the brand's own values, so they may name them. */
const TESTS = /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
const SCANNED = /\.(?:[cm]?[jt]sx?|css|scss|html?|json|webmanifest|svg|xml)$/;
const SKIPPED = /(^|\/)(node_modules|dist|\.next|\.expo|\.turbo|coverage)\/|(^|\/)pnpm-lock\.yaml$/;

const NAMED_COLOURS =
  'white|black|red|green|blue|yellow|orange|purple|pink|brown|gray|grey|navy|teal|maroon|olive|silver|gold|' +
  'cyan|magenta|lime|indigo|violet|beige|crimson|coral|salmon|tomato|khaki|ivory|lavender|turquoise|tan';

/** Values that are not a colour or face of their own, so any file may use them. */
const NEUTRAL = /^(inherit|initial|unset|currentcolor|transparent|none)$/i;
const TOKEN_REF = /^var\(--dl-[a-z0-9-]+\)$/;

const RULES = [
  // #rgb, #rgba, #rrggbb, #rrggbbaa; not an HTML entity (&#39;) and not part of a longer word.
  { kind: 'colour', re: /(?<![&\w])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])/gi },
  { kind: 'colour', re: /\b(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch)\([^)]*\)/gi },
  // A colour keyword as a style value: color: 'red' (JS), color: red; (CSS), fill="red" (SVG). Not prose such
  // as "colour=Red" in a message.
  {
    kind: 'colour',
    re: new RegExp(
      `\\b(?:[a-z-]*colou?r|background|fill|stroke)\\s*(?::\\s*(["'\`])(${NAMED_COLOURS})\\1|:\\s*(${NAMED_COLOURS})\\s*(?=[;}!])|=\\s*(["'])(${NAMED_COLOURS})\\4)`,
      'gi',
    ),
    value: (m) => (m[2] ?? m[3] ?? m[5]).toLowerCase(),
  },
  // CSS and SVG: font-family: x / font-family="x" / the font: shorthand.
  {
    kind: 'font',
    re: /\bfont(?:-family)?\s*[:=]\s*(["']?)([^;"'}\n]+)\1/gi,
    value: (m) => m[2].trim(),
    allow: (value) =>
      NEUTRAL.test(value) || TOKEN_REF.test(value) || /^var\(--dl-font-/.test(value),
  },
  // React Native and inline styles: a fontFamily given as a literal. A reference (FACES.body400) passes.
  { kind: 'font', re: /\bfontFamily\s*:\s*(["'`])([^"'`]*)\1/g, value: (m) => m[2].trim() },
];

/** Comments say "PR #123" and quote values; drop them before matching. */
function withoutComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/<!--[\s\S]*?-->/g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

/** Every hardcoded colour or face in one file, as { kind, value, line }. */
export function findViolations(text) {
  const clean = withoutComments(text);
  const found = [];
  for (const rule of RULES) {
    for (const m of clean.matchAll(rule.re)) {
      const value = rule.value ? rule.value(m) : m[0];
      if (NEUTRAL.test(value) || rule.allow?.(value)) continue;
      const line = clean.slice(0, m.index).split('\n').length;
      found.push({
        kind: rule.kind,
        value: rule.kind === 'colour' ? value.toLowerCase() : value,
        line,
      });
    }
  }
  return found.sort((a, b) => a.line - b.line);
}

export const entryOf = (path, { kind, value }) => `${path}\t${kind}\t${value}`;

/** Baseline lines: path, kind and value separated by tabs; blank lines and "# " comments are ignored. */
export function parseBaseline(text) {
  return text.split(/\r?\n/).filter((line) => line.trim() && !/^#\s/.test(line) && line !== '#');
}

/**
 * Compare findings with the baseline, occurrence by occurrence. `fresh` are findings not in the baseline;
 * `stale` are baseline lines that match nothing any more.
 */
export function compare(findings, baseline) {
  const allowance = new Map();
  for (const entry of baseline) allowance.set(entry, (allowance.get(entry) ?? 0) + 1);
  const fresh = [];
  for (const finding of findings) {
    const left = allowance.get(finding.entry) ?? 0;
    if (left > 0) allowance.set(finding.entry, left - 1);
    else fresh.push(finding);
  }
  const stale = [...allowance].flatMap(([entry, left]) => Array(left).fill(entry));
  return { fresh, stale };
}

export function inScope(path) {
  return (
    SCANNED.test(path) &&
    !SKIPPED.test(path) &&
    !TESTS.test(path) &&
    !BRAND_HOMES.some((home) => home.test(path))
  );
}

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

function main(args) {
  process.chdir(ROOT);
  const baseline = baselinePath();
  if (!existsSync(baseline)) {
    console.error(
      `brand check failed: ${baseline} is missing. Keep the file, even empty, so the check knows what is allowed.`,
    );
    return 1;
  }
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\n')
    .filter(Boolean);
  // A logo or icon copied unchanged from docs/brand is the brand itself, wherever it is served from.
  const brandFiles = new Set(
    files
      .filter((path) => path.startsWith('docs/brand/') && existsSync(path))
      .map((path) => digest(readFileSync(path))),
  );
  const findings = [];
  const scoped = files.filter(inScope);
  for (const path of scoped) {
    if (!existsSync(path)) continue;
    const bytes = readFileSync(path);
    if (brandFiles.has(digest(bytes))) continue;
    for (const violation of findViolations(bytes.toString('utf8')))
      findings.push({ ...violation, path, entry: entryOf(path, violation) });
  }

  if (args.includes('--print')) {
    for (const finding of findings) console.log(finding.entry);
    return 0;
  }
  const baselineText = readFileSync(baseline, 'utf8');
  const { fresh, stale } = compare(findings, parseBaseline(baselineText));

  if (args.includes('--prune')) {
    const drop = new Map();
    for (const entry of stale) drop.set(entry, (drop.get(entry) ?? 0) + 1);
    const kept = baselineText.split(/\r?\n/).filter((line) => {
      const left = drop.get(line) ?? 0;
      if (left === 0) return true;
      drop.set(line, left - 1);
      return false;
    });
    writeFileSync(baseline, kept.join('\n'));
    console.log(`brand check: removed ${stale.length} baseline line(s) that no longer match.`);
    return fresh.length ? 1 : 0;
  }

  for (const f of fresh)
    console.error(
      `${f.path}:${f.line}  hardcoded ${f.kind} ${f.value}: use @dip-ledger/ui tokens (NFR-16).`,
    );
  for (const entry of stale)
    console.error(
      `${baseline}: "${entry.replaceAll('\t', ' | ')}" no longer matches anything: delete the line.`,
    );
  if (fresh.length || stale.length) {
    console.error(
      `brand check failed: ${fresh.length} new finding(s), ${stale.length} stale baseline line(s). ` +
        'See docs/brand/outputs.md.',
    );
    return 1;
  }
  console.log(
    `brand check passed (${scoped.length} file(s) checked, ${findings.length} known finding(s) in the baseline, none new).`,
  );
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  process.exitCode = main(process.argv.slice(2));
