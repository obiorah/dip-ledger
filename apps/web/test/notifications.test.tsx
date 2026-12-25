import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { NotificationItem, NotificationPreference } from '@dip-ledger/contracts';
import { InboxList, pageFor } from '../components/notifications';
import { choicesFor, PreferenceTable, PushSwitch } from '../components/settings';
import { createApi, type Me } from '../lib/api';

const nothing = () => undefined;
const me = (permissions: Me['permissions']): Me => ({
  user: { id: 'u', name: 'Adaeze', email: null },
  activeTenantId: 't',
  membershipId: 'm',
  businesses: [],
  roles: [],
  permissions,
});
const owner = me({ 'shift.variance.approve.tier1': 'all', 'reports.station.view': 'all' });
const attendant = me({});
const item = (more: Partial<NotificationItem> = {}): NotificationItem => ({
  id: 'n',
  type: 'approval_requested',
  title: 'Cash variance to approve',
  body: 'A closed shift at Ikeja waits for your decision.',
  detail: 'Musa’s shift is short by ₦15,000.00.',
  stationId: 'st',
  entityType: 'shift',
  entityId: 's',
  meterGapMl: null,
  meterNozzle: null,
  createdAt: '2026-12-20T08:00:00Z',
  readAt: null,
  ...more,
});
const list = (who: Me, items: NotificationItem[]) =>
  renderToStaticMarkup(<InboxList me={who} items={items} onRead={nothing} />);

describe('notifications', () => {
  it('NOT-01 shows what happened, when, and a way to the approval', () => {
    const page = list(owner, [item()]);
    for (const text of [
      'Cash variance to approve',
      '₦15,000.00',
      '20 Dec 2026, 9:00 am',
      // README section 7 (web redesign step 6): a shift's notification opens its panel on Shifts.
      'href="/shifts?shift=s"',
      'Mark all as read',
    ])
      expect(page).toContain(text);
    expect(list(owner, [item({ readAt: '2026-12-20T09:00:00Z' })])).not.toContain('Mark');
    expect(list(owner, [])).toContain('Nothing yet');
  });

  it('NOT-01 links only to a page the person may open', () => {
    expect(pageFor(owner, item())).toBe('/shifts?shift=s');
    expect(pageFor(owner, item({ type: 'meter_anomaly' }))).toBe('/shifts?shift=s');
    expect(pageFor(me({ 'reports.station.view': 'all' }), item({ type: 'meter_anomaly' }))).toBe(
      '/shift-reports',
    );
    expect(pageFor(attendant, item({ type: 'approval_decided' }))).toBeNull();
    // DEV-09: a held record is decided elsewhere.
    const held = item({ entityType: 'sync_upload' });
    expect(pageFor(me({ 'sync.attention.decide': 'all' }), held)).toBe('/attention');
    expect(pageFor(owner, held)).toBeNull();
    const elsewhere = me({ 'shift.variance.approve.tier1': ['other'] });
    expect(pageFor(elsewhere, item())).toBeNull();
  });

  const preferences: NotificationPreference[] = [
    {
      type: 'approval_requested',
      name: 'A cash variance waits for my approval',
      channels: [
        { channel: 'in_app', enabled: true, locked: true },
        { channel: 'email', enabled: true, locked: true },
      ],
    },
    {
      type: 'approval_decided',
      name: 'A variance on my shift was decided',
      channels: [
        { channel: 'in_app', enabled: true, locked: true },
        { channel: 'email', enabled: false, locked: false },
      ],
    },
  ];

  it('NOT-02 the inbox and an approval’s email can’t be turned off here', () => {
    const page = renderToStaticMarkup(
      <PreferenceTable preferences={preferences} onChoose={nothing} />,
    );
    expect(page.match(/disabled/g)).toHaveLength(3);
    expect(page).toContain('Always on');
  });

  it('NOT-02 offers an attendant only what they can be told about', () => {
    expect(choicesFor(owner, preferences)).toHaveLength(2);
    expect(choicesFor(attendant, preferences).map(({ type }) => type)).toEqual([
      'approval_decided',
    ]);
  });

  it('NOT-07 offers push in this browser only where it can work', () => {
    const shown = (state: Parameters<typeof PushSwitch>[0]['state']) =>
      renderToStaticMarkup(<PushSwitch state={state} onTurn={nothing} />);
    expect(shown('off')).toContain('Turn on here');
    expect(shown('on')).toContain('Turn off here');
    expect(shown('blocked')).not.toContain('button');
    expect(shown('unavailable') + shown(null)).toBe('');
  });

  it('NOT-01 listens at the API’s own address', () => {
    expect(createApi('http://localhost:4000').liveUrl).toBe('ws://localhost:4000/live');
    expect(createApi('https://api.example.com/').liveUrl).toBe('wss://api.example.com/live');
  });

  it('NOT-02 sends a choice as a PUT', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    await createApi('http://api', fetchImpl).chooseNotification({
      type: 'long_shift',
      channel: 'email',
      enabled: true,
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://api/notifications/preferences',
      expect.objectContaining({ method: 'PUT' }),
    );
  });
});
