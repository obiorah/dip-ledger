import { expect, it } from 'vitest';
import { ownPath } from '../lib/own-path';

it('NFR-04 PLT-03 after signing in a person goes to a page of this site alone', () => {
  const to = (next: string) =>
    ownPath({ search: `?next=${encodeURIComponent(next)}`, origin: 'https://app.test' });
  expect(to('/stations?id=1#tanks')).toBe('/stations?id=1#tanks');
  for (const next of [
    'https://other.test',
    '//other.test',
    '/\\other.test',
    '/\t/other.test',
    '\\\\other.test',
    'javascript:alert(1)',
    '',
  ])
    expect([next, to(next)]).toEqual([next, '/']);
  expect(ownPath({ search: '', origin: 'https://app.test' })).toBe('/');
});
