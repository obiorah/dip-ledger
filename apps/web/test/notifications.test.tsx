import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type {
  NotificationItem,
  NotificationPreference,
  ShiftApproval,
} from '@dip-ledger/contracts';
import { InboxList, inboxWhen, pageFor } from '../components/notifications';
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
  tradingDay: null,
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

  it('NOT-01 the inbox reads as Needs you: full names, the pump and the litres', () => {
    const now = new Date('2026-12-20T15:00:00Z');
    const approval: ShiftApproval = {
      shiftId: 's',
      stationId: 'st',
      stationName: 'Ikeja',
      attendantName: 'Musa Ibrahim',
      tradingDay: '2026-12-20',
      pumps: ['Pump 3'],
      openedAt: '2026-12-20T05:00:00Z',
      closedAt: '2026-12-20T13:00:00Z',
      mode: 'per_transaction',
      band: 'manager',
      latePriceReading: false,
      testedMilli: '0',
      canDecide: true,
      waitingFor: 'decision',
      declarations: [
        {
          id: 'd1',
          expectedSalesKobo: '9500000',
          cardKobo: '0',
          transferKobo: '0',
          expectedCashKobo: '9500000',
          declaredCashKobo: '9050000',
          varianceKobo: '-450000',
          declaredAt: '2026-12-20T13:00:00Z',
          declaredByName: 'Musa Ibrahim',
          decision: null,
        },
      ],
    };
    const page = (items: NotificationItem[], approvals: ShiftApproval[] = [approval]) =>
      renderToStaticMarkup(
        <InboxList me={owner} items={items} approvals={approvals} now={now} onRead={nothing} />,
      );
    const toDecide = page([item()]);
    expect(toDecide).toContain('Approve Musa Ibrahim’s shortage of ₦4,500');
    expect(toDecide).toContain('Pump 3, closed');
    // A count already decided, or one the person may not decide, keeps the server's words.
    expect(page([item()], [])).toContain('Cash variance to approve');
    expect(page([item()], [{ ...approval, canDecide: false }])).toContain(
      'Cash variance to approve',
    );
    const meter = page([
      item({
        type: 'meter_anomaly',
        meterGapMl: '12500',
        meterNozzle: 'Pump 2 A',
        detail: 'Nozzle 2A opened at 1040.50; its last reading was 1028.00.',
      }),
    ]);
    expect(meter).toContain('Pump 2 A opened 12.5 L above its last closing meter');
    expect(meter).toContain('its last reading was 1028.00');
    // Today shows the clock; another day the date too.
    expect(inboxWhen('2026-12-20T13:16:00Z', now)).toBe('2:16 pm');
    expect(inboxWhen('2026-12-19T08:00:00Z', now)).toBe('19 Dec 2026, 9:00 am');
  });

  it('NOT-01 links only to a page the person may open', () => {
    expect(pageFor(owner, item())).toBe('/shifts?shift=s');
    expect(pageFor(owner, item({ type: 'meter_anomaly' }))).toBe('/shifts?shift=s');
    expect(pageFor(me({ 'reports.station.view': 'all' }), item({ type: 'meter_anomaly' }))).toBe(
      '/shift-reports?station=st#shift-s',
    );
    expect(pageFor(attendant, item({ type: 'approval_decided' }))).toBeNull();
    // DEV-09: a held record is decided elsewhere.
    const held = item({ entityType: 'sync_upload' });
    expect(pageFor(me({ 'sync.attention.decide': 'all' }), held)).toBe('/attention');
    expect(pageFor(owner, held)).toBeNull();
    const elsewhere = me({ 'shift.variance.approve.tier1': ['other'] });
    expect(pageFor(elsewhere, item())).toBeNull();
  });

  it('NOT-01 a notification about a shift of an earlier day opens Shift reports on that day, for the accountant', () => {
    const accountant = me({ 'reports.station.view': 'all' });
    const earlier = item({ type: 'shift_closed', tradingDay: '2026-12-18' });
    expect(pageFor(accountant, earlier)).toBe('/shift-reports?station=st&day=2026-12-18#shift-s');
    const page = list(accountant, [earlier]);
    expect(page).toContain('href="/shift-reports?station=st&amp;day=2026-12-18#shift-s"');
    // Not about a shift: no day.
    expect(
      pageFor(accountant, item({ type: 'shift_closed', entityType: 'price', tradingDay: null })),
    ).toBe('/shift-reports?station=st');
  });

  it('NOT-01 only a request to decide takes the words of a decision; a large variance keeps its own', () => {
    const now = new Date('2026-12-20T15:00:00Z');
    const approval = {
      shiftId: 's',
      stationId: 'st',
      stationName: 'Ikeja',
      attendantName: 'Chidi Okeke',
      tradingDay: '2026-12-20',
      pumps: ['Pump 1'],
      openedAt: '2026-12-20T05:00:00Z',
      closedAt: '2026-12-20T13:00:00Z',
      mode: 'per_transaction',
      band: 'owner',
      latePriceReading: false,
      testedMilli: '0',
      canDecide: true,
      waitingFor: 'decision',
      declarations: [
        {
          id: 'd1',
          expectedSalesKobo: '9500000',
          cardKobo: '0',
          transferKobo: '0',
          expectedCashKobo: '9500000',
          declaredCashKobo: '8000000',
          varianceKobo: '-1500000',
          declaredAt: '2026-12-20T13:00:00Z',
          declaredByName: 'Chidi Okeke',
          decision: null,
        },
      ],
    } satisfies ShiftApproval;
    const page = renderToStaticMarkup(
      <InboxList
        me={owner}
        items={[
          item({ id: 'a' }),
          item({
            id: 'b',
            type: 'variance_above_tier2',
            title: 'Large cash variance',
            body: 'A shift at Ikeja is short by more than the manager may approve.',
            detail: '',
          }),
        ]}
        approvals={[approval]}
        now={now}
        onRead={nothing}
      />,
    );
    expect(page.split('Approve Chidi Okeke’s shortage of ₦15,000')).toHaveLength(2);
    expect(page).toContain('Large cash variance');
    expect(page).toContain('short by more than the manager may approve');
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
