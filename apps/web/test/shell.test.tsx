import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { NotificationPreference } from '@dip-ledger/contracts';
import type { Me } from '../lib/api';
import { isCurrent, menuFor, roleText, scopeText } from '../lib/session';
import { formatClock, formatDay } from '../lib/time';
import { nowText } from '../components/PageHead';
import { NotificationsButton } from '../components/NotificationsButton';
import { PushLine } from '../components/notifications';
import { PreferenceBlocks } from '../components/settings';
import { SideMenu } from '../components/SideMenu';

const nothing = () => undefined;
const kano = { id: 't-kano', name: 'Kano Fuels', logo: null };

function me(overrides: Partial<Me>): Me {
  return {
    user: { id: 'u-1', name: 'Ada', email: null },
    activeTenantId: kano.id,
    membershipId: 'm-1',
    businesses: [kano],
    roles: [],
    permissions: {},
    ...overrides,
  };
}

const owner = me({
  roles: [{ role: 'owner', stationId: null }],
  permissions: {
    'shift.variance.approve.tier1': 'all',
    'reports.station.view': 'all',
    'station.setup': 'all',
    'staff.edit': 'all',
    'device.register': 'all',
    'sync.attention.view': 'all',
    'audit.log.view': 'all',
  },
});

const manager = me({
  roles: [{ role: 'station_manager', stationId: 's-1' }],
  permissions: {
    'shift.variance.approve.tier1': ['s-1'],
    'reports.station.view': ['s-1'],
    'station.setup': ['s-1'],
    'staff.edit': ['s-1'],
    'device.register': ['s-1'],
    'sync.attention.view': ['s-1'],
  },
});

const accountant = me({
  roles: [{ role: 'accountant', stationId: null }],
  permissions: { 'reports.station.view': 'all', 'audit.log.view': 'all' },
});

const labels = (person: Me, path = '/') =>
  menuFor(person, path).groups.map((group) => [group.title, group.items.map((item) => item.label)]);

describe('ROLE-06 NFR-25 the side menu', () => {
  it('ROLE-06 groups the owner’s pages under Operations, Setup, People and Records', () => {
    expect(labels(owner)).toEqual([
      ['Operations', ['Shifts', 'Tanks', 'Deliveries', 'Needs attention', 'Mart', 'Bank']],
      ['Setup', ['Stations', 'Products', 'Prices']],
      ['People', ['Staff', 'Devices']],
      ['Records', ['Reports', 'Shift reports', 'Audit log']],
    ]);
  });

  it('ROLE-06 leaves out a group with no page the person may open', () => {
    expect(labels(accountant)).toEqual([
      ['Operations', ['Tanks', 'Deliveries', 'Mart', 'Bank']],
      ['Records', ['Reports', 'Shift reports', 'Audit log']],
    ]);
    expect(labels(me({}))).toEqual([]);
  });

  it('ROLE-06 calls Stations "My station" for someone who sets up one station', () => {
    expect(labels(manager)).toContainEqual(['Setup', ['My station', 'Products', 'Prices']]);
  });

  it('NFR-25 marks the parent item current on a page inside it', () => {
    expect(isCurrent('/stations', '/stations/s-1')).toBe(true);
    expect(isCurrent('/stations', '/stations')).toBe(true);
    expect(isCurrent('/shifts', '/shift-reports')).toBe(false);
    expect(isCurrent('/', '/stations')).toBe(false);
    expect(menuFor(owner, '/').home.current).toBe(true);
    const current = menuFor(owner, '/stations/s-1')
      .groups.flatMap((group) => group.items)
      .filter((item) => item.current);
    expect(current.map((item) => item.label)).toEqual(['Stations']);
  });

  it('ROLE-06 shows Home, Settings and Sign out to everyone, even with no permission', () => {
    for (const person of [owner, manager, accountant, me({})]) {
      const html = renderToStaticMarkup(
        <SideMenu
          me={person}
          pathname="/settings"
          scope="All 2 stations"
          waiting={null}
          onChooseBusiness={nothing}
          onSignOut={nothing}
        />,
      );
      expect(html).toContain('href="/"');
      expect(html).toContain('aria-current="page" href="/settings"');
      expect(html).toContain('Sign out');
    }
  });

  it('SHF-11 shows the waiting count on Shifts, and no badge at nought', () => {
    const render = (waiting: number | null) =>
      renderToStaticMarkup(
        <SideMenu
          me={owner}
          pathname="/"
          scope="All 2 stations"
          waiting={waiting}
          onChooseBusiness={nothing}
          onSignOut={nothing}
        />,
      );
    expect(render(3)).toContain('aria-label="3 waiting"');
    expect(render(0)).not.toContain('waiting"');
    expect(render(null)).not.toContain('waiting"');
  });

  it('PLT-08 shows the business switcher only with several businesses', () => {
    const render = (person: Me) =>
      renderToStaticMarkup(
        <SideMenu
          me={person}
          pathname="/"
          scope="Ikeja"
          waiting={null}
          onChooseBusiness={nothing}
          onSignOut={nothing}
        />,
      );
    expect(render(owner)).not.toContain('<select');
    const two = me({ businesses: [kano, { id: 't-2', name: 'Ibadan Oil', logo: null }] });
    expect(render(two)).toContain('aria-label="Business"');
  });

  it('NFR-25 names the station, or how many, under the business', () => {
    expect(scopeText([{ name: 'Sunrise Ikeja' }])).toBe('Sunrise Ikeja');
    expect(scopeText([{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }])).toBe(
      'All 4 stations',
    );
    expect(scopeText([])).toBe('No station yet');
  });

  it('NFR-25 names each role once at the foot of the menu', () => {
    const two = me({
      roles: [
        { role: 'station_manager', stationId: 's-1' },
        { role: 'station_manager', stationId: 's-2' },
        { role: 'accountant', stationId: null },
      ],
    });
    expect(roleText(two)).toBe('Station manager, Accountant');
  });
});

describe('NFR-25 the page head', () => {
  it('NFR-25 writes the trading day and the time in Lagos', () => {
    expect(formatDay('2026-12-22')).toBe('Tuesday 22 December 2026');
    expect(formatClock(new Date('2026-12-22T15:40:00Z'))).toBe('4:40 pm');
    expect(nowText(new Date('2026-12-22T15:40:00Z'), '06:00')).toBe(
      'Tuesday 22 December 2026, 4:40 pm',
    );
  });

  it('BR-NUM-04 shows the trading day, not the date, before the day starts', () => {
    // 05:00 in Lagos on 23 December is still the trading day of 22 December when it starts at 06:00.
    expect(nowText(new Date('2026-12-23T04:00:00Z'), '06:00')).toBe(
      'Tuesday 22 December 2026, 5:00 am',
    );
    expect(nowText(new Date('2026-12-23T04:00:00Z'), null)).toBe('5:00 am');
  });

  it('NOT-01 the Notifications button says how many are unread', () => {
    const html = renderToStaticMarkup(<NotificationsButton unread={4} onOpen={() => undefined} />);
    expect(html).toContain('aria-label="Notifications, 4 unread"');
    expect(
      renderToStaticMarkup(<NotificationsButton unread={0} onOpen={() => undefined} />),
    ).toContain('aria-label="Notifications"');
  });
});

describe('NOT-02 NOT-07 how to tell me, now in Settings', () => {
  it('NOT-07 the Notifications page says the push state and links to Settings', () => {
    expect(renderToStaticMarkup(<PushLine state="on" />)).toContain(
      'This browser gets your push messages.',
    );
    expect(renderToStaticMarkup(<PushLine state="off" />)).toContain(
      'Push messages are off in this browser.',
    );
    expect(renderToStaticMarkup(<PushLine state="blocked" />)).toContain('blocks push messages');
    for (const state of ['on', 'off', 'blocked', 'unavailable', null] as const) {
      expect(renderToStaticMarkup(<PushLine state={state} />)).toContain(
        'href="/settings#how-to-tell-me"',
      );
    }
  });

  it('NOT-02 on a phone each type is a block, and what cannot be turned off is Always on', () => {
    const preferences: NotificationPreference[] = [
      {
        type: 'shift.variance',
        name: 'A cash difference needs a decision',
        channels: [
          { channel: 'in_app', enabled: true, locked: true },
          { channel: 'push', enabled: true, locked: false },
          { channel: 'email', enabled: false, locked: false },
        ],
      },
    ];
    const html = renderToStaticMarkup(
      <PreferenceBlocks preferences={preferences} onChoose={nothing} />,
    );
    expect(html).toContain('role="group" aria-label="A cash difference needs a decision"');
    expect(html.match(/type="checkbox"/g)).toHaveLength(3);
    expect(html.match(/disabled=""/g)).toHaveLength(1);
    expect(html).toContain('Always on');
    expect(html).toContain('<span>Email</span>');
  });
});
