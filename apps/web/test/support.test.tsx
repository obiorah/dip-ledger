import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { SupportOverview } from '@dip-ledger/contracts';
import { SupportAccessView, SupportBar } from '../components/support';
import type { Me } from '../lib/api';

const html = (access: Partial<SupportOverview>) =>
  renderToStaticMarkup(
    <SupportAccessView
      access={{ read: null, write: null, grants: [], ...access }}
      act={() => Promise.resolve(true)}
    />,
  );

it('ADM-06 the owner can open it for 1, 4 or 24 hours', () => {
  const page = html({});
  for (const hours of ['1 hour<', '4 hours<', '24 hours<']) expect(page).toContain(hours);
  expect(page).toContain('can change nothing');
  expect(page).not.toContain('Allow changes');
});

it('ADM-06 says until when it is open, and offers changes as a second step', () => {
  const page = html({ read: '2027-01-05T09:00:00Z' });
  expect(page).toContain('5 Jan 2027, 10:00 am');
  expect(page).toContain('End it now');
  expect(page).toContain('Allow changes');
  expect(html({ read: '2027-01-05T09:00:00Z', write: '2027-01-05T08:00:00Z' })).toContain(
    'Stop changes',
  );
});

it('ADM-06 an admin always sees whose business it is and that they cannot change it', () => {
  const me: Me = {
    user: { id: 'u', name: 'Dip Ledger support', email: 'a@example.com' },
    activeTenantId: 't',
    membershipId: 'm',
    businesses: [{ id: 't', name: 'Obi Fuels', logo: null }],
    roles: [],
    permissions: {},
  };
  const bar = (one: Me) =>
    renderToStaticMarkup(
      <SupportBar me={one} pathname="/" onEnded={() => undefined} onLeave={() => undefined} />,
    );
  expect(bar(me)).toBe('');
  const shown = bar({ ...me, support: { until: '2027-01-05T09:00:00Z', mayWrite: false } });
  expect(shown).toContain('looking at Obi Fuels');
  expect(shown).toContain('You can change nothing');
});
