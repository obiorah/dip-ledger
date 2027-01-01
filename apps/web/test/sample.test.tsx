import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SampleState } from '@dip-ledger/contracts';
import { SampleBarView, SampleCardView } from '../components/sample';
import { SideMenu } from '../components/SideMenu';
import type { Me } from '../lib/api';
import { barredPage, menuFor, tenantStep } from '../lib/session';

const nothing = () => undefined;
const own = { id: 't-own', name: 'Obi Fuels', logo: null, sampleOf: null };
const sample = { id: 't-sample', name: 'Sample business', logo: null, sampleOf: own.id };
const me = (activeTenantId: string | null): Me => ({
  user: { id: 'u', name: 'Obi', email: 'o@example.com' },
  activeTenantId,
  membershipId: 'm',
  businesses: [own, sample],
  roles: [{ role: 'owner', stationId: null }],
  permissions: { 'subscription.manage': 'all', 'reports.station.view': 'all' },
});
const bar = (who: Me, lacks: string[] = []) =>
  renderToStaticMarkup(
    <SampleBarView
      me={who}
      plan={{ name: 'Growth', lacks }}
      busy={false}
      error={null}
      onBack={nothing}
      onRemove={nothing}
    />,
  );
const card = (state: SampleState, busy = false) =>
  renderToStaticMarkup(
    <SampleCardView
      sample={state}
      busy={busy}
      error={null}
      onLoad={nothing}
      onOpen={nothing}
      onRemove={nothing}
    />,
  );

describe('ONB-05 sample data in the back office', () => {
  it('ONB-05 the line says that nothing is real and leads back; there is none in a real business', () => {
    expect(bar(me(own.id))).toBe('');
    const shown = bar(me(sample.id));
    expect(shown).toContain('Sample data. Nothing here is real.');
    expect(shown).toContain('Back to Obi Fuels');
    expect(shown).toContain('Remove sample data');
    // Nobody can put it away.
    expect(shown).not.toContain('Put away');
  });

  it('ONB-05 a Starter owner reads which plan it shows, and sees it beside the pages theirs lacks', () => {
    expect(bar(me(sample.id), ['mart.pos'])).toContain(
      'It shows the Growth plan. Your plan does not include: Mart till.',
    );
    const menu = (lacks: string[]) =>
      renderToStaticMarkup(
        <SideMenu
          me={me(sample.id)}
          pathname="/"
          scope="Sample station"
          waiting={null}
          sample={{ name: 'Growth', lacks }}
          onChooseBusiness={nothing}
          onSignOut={nothing}
        />,
      );
    expect(menu(['mart.pos'])).toContain('Mart</span><span class="plan-tag">Growth</span>');
    expect(menu(['mart.pos'])).toContain('Sample business (not real)');
    expect(menu([])).not.toContain('plan-tag');
  });

  it('ONB-05 there is no billing page in it', () => {
    const pages = (who: Me) =>
      menuFor(who, '/').groups.flatMap(({ items }) => items.map(({ href }) => href));
    expect(pages(me(own.id))).toContain('/billing');
    expect(pages(me(sample.id))).not.toContain('/billing');
    expect(barredPage(me(sample.id), '/billing')?.label).toBe('Plan and billing');
  });

  it('ONB-05 signing in opens the real business, never the sample', () => {
    expect(tenantStep(me(null))).toEqual({ kind: 'activate', tenantId: own.id });
  });

  it('ONB-05 the card loads it, opens it, and says when it is being removed', () => {
    expect(card({ state: 'none' })).toContain('Load sample data');
    expect(card({ state: 'none' }, true)).toContain('This takes a few seconds');
    const ready = card({ state: 'ready', tenantId: sample.id });
    expect(ready).toContain('Open sample data');
    expect(ready).toContain('Remove sample data');
    expect(card({ state: 'removing' })).toContain('is being removed');
  });
});
