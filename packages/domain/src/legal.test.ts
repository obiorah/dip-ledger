import { expect, it } from 'vitest';
import { areLegalVersionsCurrent, LEGAL_DOCUMENTS, LEGAL_VERSIONS } from './legal.js';

it('NFR-08 a yes counts only for the versions that are shown now', () => {
  expect(areLegalVersionsCurrent(LEGAL_VERSIONS)).toBe(true);
  for (const document of LEGAL_DOCUMENTS)
    expect(areLegalVersionsCurrent({ ...LEGAL_VERSIONS, [document]: '2026-01-01' })).toBe(false);
});
