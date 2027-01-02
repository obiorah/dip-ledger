// NFR-19: every acceptance criterion of Phase 1 has a test that names its ID, and every business rule of Phase 1 has one in
// packages/domain. The criteria are those that docs/SPRINT-PLAN.md gives to P1.1 to P1.8, and the NFRs of docs/PRD.md.
//
// A criterion that no automated test can prove is listed below with the reason. An exception that is no longer needed fails too,
// so the lists only ever shrink. That a test proves the whole criterion is for a person to judge: docs/PHASE-1-CHECK.md.
//
//   node scripts/check-criteria.mjs        (run by `pnpm lint`)

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** No automated test names these. */
export const NO_TEST = {
  'NFR-07':
    'A review by a person (docs/SECURITY-REVIEW.md) and a step of CI: the known faults of packages, `pnpm audit:production`.',
  'NFR-12': 'Needs Backblaze B2: the copy of the files is made by infra/dokploy/files-backup.sh.',
  'NFR-19': 'It is this check; its own tests are in scripts/check-criteria.test.mjs.',
  'NFR-20': 'It is CI itself: .github/workflows/ci.yml.',
  'NFR-21': 'Needs the server with Dokploy: docs/STAGING.md.',
  'NFR-23': 'Phase 2: there is no AI call yet.',
  'NFR-24': 'Phase 2: there are no AI prompts yet.',
};

/** Rules without maths: the database or the API keeps them, and a test there names them. */
export const NOT_IN_DOMAIN = {
  'BR-SHF-01': 'A unique index keeps a nozzle out of a second open shift: apps/api/test/shifts.',
  'BR-SHF-13':
    'A state that is recorded, without a calculation: apps/web/test/shift-reports.test.tsx.',
};

/** "BR-SHF-01 to 13; NOT-01, NOT-02" as single IDs. */
export function idsIn(text) {
  const ids = new Set();
  const two = (n) => String(n).padStart(2, '0');
  for (const [, area, first, last, more] of text.matchAll(
    /\b((?:BR-)?[A-Z]+\d?-)(\d\d)(?: to (?:\1)?(\d\d))?((?:, \d\d\b)*)/g,
  )) {
    for (let n = Number(first); n <= Number(last ?? first); n++) ids.add(area + two(n));
    for (const [n] of more.matchAll(/\d\d/g)) ids.add(area + n);
  }
  return ids;
}

/** What P1.1 to P1.8 promise. */
export function criteriaOf(plan) {
  const phase = plan.slice(plan.indexOf('\n### P1.1 '), plan.indexOf('\n### P1.9 '));
  const lines = phase.split('\n').filter((line) => line.startsWith('- **Acceptance criteria:**'));
  return idsIn(lines.join('\n'));
}

/** The names of the tests in a file. One that is skipped or still to be written does not count. */
export function testNames(source) {
  return [
    ...source.matchAll(
      /\b(?:it|test|describe)(?:\.(?:each|for)\((?:[^()]|\([^()]*\))*\)|\.(?:concurrent|sequential))?\(\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`)/g,
    ),
  ].map(([, one, two, three]) => one ?? two ?? three);
}

/** What is wrong, as sentences. `tests` is a list of { file, names }. */
export function problemsOf({ criteria, prd, tests, noTest, notInDomain }) {
  const problems = [];
  const named = (among) =>
    new Set(among.flatMap(({ names }) => names.flatMap((n) => [...idsIn(n)])));
  const anywhere = named(tests);
  const inDomain = named(tests.filter(({ file }) => file.startsWith('packages/domain/')));
  const look = (ids, found, exceptions, missing) => {
    for (const id of ids) {
      if (!found.has(id) && !exceptions[id]) problems.push(`${id}: ${missing}`);
      if (found.has(id) && exceptions[id])
        problems.push(`${id}: has a test now; take it out of the exceptions`);
    }
    for (const id of Object.keys(exceptions))
      if (!ids.includes(id))
        problems.push(`${id}: an exception for something that is not in Phase 1`);
  };
  for (const id of criteria)
    if (!prd.includes(`**${id}**`)) problems.push(`${id}: not in docs/PRD.md`);
  look([...criteria], anywhere, noTest, 'no test names it');
  look(
    [...criteria].filter((id) => id.startsWith('BR-')),
    inDomain,
    notInDomain,
    'a shared rule that no test in packages/domain names',
  );
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const read = (file) => readFileSync(`${ROOT}/${file}`, 'utf8');
  const prd = read('docs/PRD.md');
  const nfrs = [...prd.matchAll(/\*\*(NFR-\d\d)\*\*/g)].map(([, id]) => id);
  const criteria = new Set([...criteriaOf(read('docs/SPRINT-PLAN.md')), ...nfrs]);
  const tests = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\n')
    .filter(
      (file) => /\.test\.(tsx?|mjs)$/.test(file) && !file.startsWith('scripts/check-criteria'),
    )
    .map((file) => ({ file, names: testNames(read(file)) }));
  const problems = problemsOf({
    criteria,
    prd,
    tests,
    noTest: NO_TEST,
    notInDomain: NOT_IN_DOMAIN,
  });
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.log(
    `${criteria.size} criteria of Phase 1: each has a test with its ID, or one of ${Object.keys(NO_TEST).length + Object.keys(NOT_IN_DOMAIN).length} exceptions.`,
  );
}
