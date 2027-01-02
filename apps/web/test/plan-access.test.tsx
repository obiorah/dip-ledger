// BIL-08, BR-SUB-09: the menu, the pages and their buttons follow what the business's plan includes.
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { FeatureKey } from '@dip-ledger/domain';
import { ExpenseTable } from '../components/expenses';
import { RestOfDay } from '../components/dashboard';
import { FeaturePart, PlanProvider, useViewOnly, Writes } from '../components/plan-access';
import { SideMenu } from '../components/SideMenu';
import { usePlanTabs } from '../components/usePlanTabs';
import type { Me } from '../lib/api';
import type { Entitlements } from '../lib/billing-api';
import { featureAccess, menuFor, PAGE_FEATURES } from '../lib/session';

const address = vi.hoisted(() => ({ tab: null as string | null }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/products',
  useSearchParams: () => new URLSearchParams(address.tab ? { tab: address.tab } : {}),
}));

const MART: readonly FeatureKey[] = ['mart.pos'];
const nothing = () => undefined;
const plan = (fuel: boolean, mart: boolean, viewOnly: FeatureKey[] = []): Entitlements => ({
  plan: { key: 'starter', name: 'Starter', version: 1 },
  status: 'active',
  readOnly: false,
  readOnlyAt: null,
  features: { 'forecourt.shifts': fuel, 'mart.pos': mart },
  limits: { stations: null, users: '15', devices: '3' },
  viewOnly,
});
const owner: Me = {
  user: { id: 'u', name: 'Obi', email: null },
  activeTenantId: 't',
  membershipId: 'm',
  businesses: [{ id: 't', name: 'Obi Fuels', logo: null }],
  roles: [{ role: 'owner', stationId: null }],
  permissions: {
    'subscription.manage': 'all',
    'shift.variance.approve.tier1': 'all',
    'reports.station.view': 'all',
    'purchase.order.create': 'all',
    'company.settings.manage': 'all',
  },
};
const inPlan = (of: Entitlements, body: ReactNode, mayChange = true) =>
  renderToStaticMarkup(<PlanProvider value={{ plan: of, owner: mayChange }}>{body}</PlanProvider>);
const pages = (of: Entitlements | null) =>
  menuFor(owner, '/', of).groups.flatMap((group) =>
    group.items.map((item) => (item.viewOnly ? `${item.href} (view)` : item.href)),
  );

describe('BIL-08 the menu and the pages', () => {
  it('BIL-08 a plan without the mart has no Mart and no Shop stock, and everything of the fuel', () => {
    const all = pages(plan(true, true));
    expect(all).toEqual(expect.arrayContaining(['/mart', '/stock', '/shifts', '/bank']));
    const starter = pages(plan(true, false));
    expect(all.filter((href) => !starter.includes(href))).toEqual(['/mart', '/stock']);
  });

  it('BIL-08 banking, expenses and reports stay with either feature, and go with neither', () => {
    const shared = ['/expenses', '/bank', '/reports'];
    for (const of of [plan(true, false), plan(false, true)])
      for (const href of shared) expect(featureAccess(of, PAGE_FEATURES[href])).toBe('all');
    for (const href of shared)
      expect(featureAccess(plan(false, false), PAGE_FEATURES[href])).toBe('none');
  });

  it('BIL-08 a plan that could not be read hides nothing: the API decides', () => {
    expect(pages(null)).toEqual(pages(plan(true, true)));
  });

  it('BR-SUB-09 a removed feature stays in the menu, marked as to look at only', () => {
    expect(pages(plan(true, false, ['mart.pos']))).toEqual(
      expect.arrayContaining(['/mart (view)', '/stock (view)', '/shifts']),
    );
    const menu = renderToStaticMarkup(
      <SideMenu
        me={owner}
        pathname="/"
        scope="Ikeja"
        waiting={null}
        plan={plan(true, false, ['mart.pos'])}
        onChooseBusiness={nothing}
        onSignOut={nothing}
      />,
    );
    expect(menu).toContain('Mart</span><span class="plan-tag">View only</span>');
  });

  it('BIL-08 a page opened by its address says what the plan includes, and how to get more', () => {
    const page = <FeaturePart needs={MART}>the tills</FeaturePart>;
    const mine = inPlan(plan(true, false), page);
    expect(mine).toContain('Mart till is not in your plan');
    expect(mine).toContain('Your Starter plan includes Fuel shifts, unlimited stations, 15 users');
    expect(mine).toContain('<a href="/billing">See the plans</a>');
    expect(mine).not.toContain('the tills');
    const theirs = inPlan(plan(true, false), page, false);
    expect(theirs).toContain('Ask the owner to change the plan.');
    expect(theirs).not.toContain('href');
    expect(inPlan(plan(true, true), page)).toBe('the tills');
  });

  it('BIL-08 Products opens on the fuels without the mart, and a mart tab’s address still answers', () => {
    const Tabs = () => {
      const [tab, , shown] = usePlanTabs(['items', 'fuel'], { items: MART });
      return `${tab} of ${shown.join()}`;
    };
    expect(inPlan(plan(true, true), <Tabs />)).toBe('items of items,fuel');
    expect(inPlan(plan(true, false), <Tabs />)).toBe('fuel of fuel');
    address.tab = 'items';
    try {
      expect(inPlan(plan(true, false), <Tabs />)).toBe('items of fuel');
    } finally {
      address.tab = null;
    }
  });

  it('BIL-08 Home says nothing of shop sales to a business without the mart', () => {
    const figures = {
      shopKobo: null,
      cardDifferenceKobo: null,
      wetStock: { varianceMilli: null, missing: [], otherUnits: [] },
      expenses: { approvedKobo: '0', pendingKobo: '0' },
      toLodgeKobo: null,
      alerts: [],
    } as unknown as Parameters<typeof RestOfDay>[0]['figures'];
    expect(inPlan(plan(true, false), <RestOfDay figures={figures} />)).not.toContain('Shop sales');
    expect(inPlan(plan(true, true), <RestOfDay figures={figures} />)).toContain('Shop sales');
  });
});

describe('BR-SUB-09 a feature the plan has no more', () => {
  const lost = plan(true, false, ['mart.pos']);

  it('BR-SUB-09 its page shows with a line above it, and without what records anything', () => {
    const page = (
      <FeaturePart needs={MART}>
        <p>the tills</p>
        <Writes>
          <button type="button">New promotion</button>
        </Writes>
      </FeaturePart>
    );
    const html = inPlan(lost, page);
    expect(html).toContain('the tills');
    expect(html).toContain('You can look at everything you recorded and export it');
    expect(html).toContain('See the plans');
    expect(html).not.toContain('New promotion');
    expect(inPlan(lost, page, false)).toContain('Ask the owner to change the plan.');
    expect(inPlan(plan(true, true), page)).toContain('New promotion');
  });

  it('BR-SUB-09 a button on a page of no feature goes too, and an expense keeps its row without Approve', () => {
    const decide = (
      <Writes needs={['forecourt.shifts']}>
        <button type="button">Approve</button>
      </Writes>
    );
    expect(inPlan(plan(false, true, ['forecourt.shifts']), decide)).toBe('');
    expect(inPlan(plan(true, false), decide)).toContain('Approve');

    const table = (
      <FeaturePart needs={['forecourt.shifts', 'mart.pos']}>
        <ExpenseTable
          onAction={nothing}
          expenses={[
            {
              id: 'e-1',
              categoryName: 'Diesel',
              payee: 'Musa',
              note: null,
              amountKobo: '500000',
              stationName: 'Ikeja',
              source: 'shift_cash',
              madeBy: 'Ada',
              madeAt: '2027-01-01T10:00:00.000Z',
              status: 'pending',
              hasReceipt: false,
              may: { approve: true, reject: true, withdraw: false, reverse: false },
            } as unknown as Parameters<typeof ExpenseTable>[0]['expenses'][number],
          ]}
        />
      </FeaturePart>
    );
    const html = inPlan(plan(false, false, ['forecourt.shifts']), table);
    expect(html).toContain('Diesel');
    expect(html).not.toContain('<button');
    expect(inPlan(plan(true, false), table)).toContain('Approve');
  });

  it('BR-SUB-09 nothing is to look at only outside such a page', () => {
    const Says = () => String(useViewOnly());
    expect(inPlan(lost, <Says />)).toBe('false');
    expect(renderToStaticMarkup(<Says />)).toBe('false');
  });
});
