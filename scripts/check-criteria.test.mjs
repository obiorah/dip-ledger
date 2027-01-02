// NFR-19: tests for the check of the criteria (scripts/check-criteria.mjs). Run by `pnpm lint:criteria`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { criteriaOf, idsIn, problemsOf, testNames } from './check-criteria.mjs';

test('NFR-19 reads the ranges of the sprint plan', () => {
  assert.deepEqual(
    [...idsIn('BIL-01 to BIL-03, BIL-12; BR-NUM-01 to 02 and BR-PRC-01, 02; EXP1-06.')],
    [
      'BIL-01',
      'BIL-02',
      'BIL-03',
      'BIL-12',
      'BR-NUM-01',
      'BR-NUM-02',
      'BR-PRC-01',
      'BR-PRC-02',
      'EXP1-06',
    ],
  );
  const plan = [
    '',
    '### P1.1 A',
    '- **Acceptance criteria:** PLT-01.',
    '- **Carried:** PLT-02.',
    '### P1.9 Buffer',
    '- **Acceptance criteria:** PLT-03.',
  ].join('\n');
  assert.deepEqual([...criteriaOf(plan)], ['PLT-01']);
});

test('NFR-19 finds the names of tests, and not those that are skipped', () => {
  const source = `
    it('PLT-01 a', () => {}); it.each([[1, f(2)]])('PLT-02 %s', () => {});
    describe("PLT-03 it's", () => {}); test(
      \`PLT-04\`, () => {});
    it.skip('PLT-05', () => {}); it.todo('PLT-06'); // PLT-07`;
  assert.deepEqual(testNames(source), ['PLT-01 a', 'PLT-02 %s', "PLT-03 it's", 'PLT-04']);
});

test('NFR-19 names what has no test, a rule that packages/domain does not test, and an exception that is not needed', () => {
  const given = {
    criteria: new Set(['PLT-01', 'BR-SHF-01', 'BR-SHF-02']),
    prd: '**PLT-01** **BR-SHF-01**',
    tests: [
      { file: 'apps/api/test/a.test.ts', names: ['BR-SHF-01 a'] },
      { file: 'packages/domain/src/a.test.ts', names: ['BR-SHF-02 b'] },
    ],
    noTest: {},
    notInDomain: {},
  };
  assert.deepEqual(problemsOf(given), [
    'BR-SHF-02: not in docs/PRD.md',
    'PLT-01: no test names it',
    'BR-SHF-01: a shared rule that no test in packages/domain names',
  ]);
  assert.deepEqual(
    problemsOf({
      ...given,
      prd: '**PLT-01** **BR-SHF-01** **BR-SHF-02**',
      noTest: { 'PLT-01': 'why', 'PLT-09': 'why' },
      notInDomain: { 'BR-SHF-01': 'why', 'BR-SHF-02': 'why' },
    }),
    [
      'PLT-09: an exception for something that is not in Phase 1',
      'BR-SHF-02: has a test now; take it out of the exceptions',
    ],
  );
});
