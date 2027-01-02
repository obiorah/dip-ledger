import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type {
  NotificationItem,
  Overview,
  OverviewShift,
  OverviewTotals,
  ShiftApproval,
} from '@dip-ledger/contracts';
import {
  homeTitle,
  incompleteNotes,
  LitresCard,
  NeedsCard,
  NOTHING_FOR_YOU,
  openText,
  PaidCard,
  BigFigure,
  TodayFigures,
} from '../components/home';
import {
  forInformation,
  needsOf,
  needText,
  unseenOf,
  whenText,
  type NeedsData,
} from '../components/needs';
import { InfoRows, NeedRows } from '../components/NotificationsPanel';
import { pageFor } from '../components/notifications';
import { homeRows, ShiftPhoneRow, type ShiftRow } from '../components/shift-panel';
import { shiftHref } from '../components/useShiftParam';
import { REFRESH_MS, watchVisible } from '../components/useData';
import type { VisibleDocument } from '../lib/live-refresh';
import type { Device, Me } from '../lib/api';
import { Mark } from '../components/ui';

const nothing = () => undefined;
const me = (permissions: Me['permissions']): Me => ({
  user: { id: 'u', name: 'Adaeze', email: null },
  activeTenantId: 't',
  membershipId: 'm',
  businesses: [],
  roles: [],
  permissions,
});
const owner = me({
  'shift.variance.approve.tier1': 'all',
  'shift.variance.approve.tier2': 'all',
  'reports.station.view': 'all',
  'device.register': 'all',
});
const accountant = me({ 'reports.station.view': 'all' });
import { dayFigures } from './support-overview';

const NOW = new Date('2026-12-24T15:00:00Z'); // 4:00 pm in Lagos

const approval = (more: Partial<ShiftApproval> = {}): ShiftApproval => ({
  shiftId: 'w1',
  stationId: 'ikeja',
  stationName: 'Ikeja',
  attendantName: 'Musa Ibrahim',
  tradingDay: '2026-12-19',
  pumps: ['Pump 3'],
  openedAt: '2026-12-19T05:00:00Z',
  closedAt: '2026-12-19T13:00:00Z',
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
      declaredAt: '2026-12-19T13:00:00Z',
      declaredByName: 'Musa Ibrahim',
      decision: null,
    },
  ],
  ...more,
});

const notification = (more: Partial<NotificationItem> = {}): NotificationItem => ({
  id: 'n1',
  type: 'meter_anomaly',
  title: 'Opening meter does not match',
  body: 'A shift at Ikeja opened with a meter that differs from the last closing.',
  detail: 'Nozzle 2A opened at 1040.50; its last reading was 1028.00.',
  stationId: 'ikeja',
  entityType: 'shift',
  entityId: 'o1',
  tradingDay: null,
  meterGapMl: '12500',
  meterNozzle: 'Pump 2 A',
  createdAt: '2026-12-24T13:16:00Z',
  readAt: null,
  ...more,
});

const totals = (more: Partial<OverviewTotals> = {}): OverviewTotals => ({
  salesKobo: '123456789',
  fuels: [
    {
      productId: 'p',
      name: 'PMS',
      presetKey: 'PMS',
      unit: 'litre',
      soldMilli: '1500000',
      valueKobo: '0',
    },
    {
      productId: 'a',
      name: 'AGO',
      presetKey: 'AGO',
      unit: 'litre',
      soldMilli: '500000',
      valueKobo: '0',
    },
  ],
  cashDifferenceKobo: '-500000',
  countedShifts: 2,
  waitingShifts: 1,
  openShifts: 2,
  reportAtClose: 0,
  paid: { cashKobo: '6000000', cardKobo: '3000000', transferKobo: '1000000' },
  ...more,
});

const shift = (more: Partial<OverviewShift> = {}): OverviewShift => ({
  shiftId: 'o1',
  tradingDay: '2026-12-24',
  stationId: 'ikeja',
  stationName: 'Ikeja',
  attendantName: 'Halima Sani',
  pumps: ['Pump 2'],
  openedAt: '2026-12-24T05:00:00Z',
  closedAt: null,
  mode: 'per_transaction',
  status: 'open',
  salesKobo: '100000',
  varianceKobo: null,
  cardAlertKobo: null,
  cardAmounts: null,
  ...more,
});

const overview = (more: Partial<Overview> = {}): Overview => ({
  tradingDay: '2026-12-24',
  today: true,
  figures: dayFigures({ cashDifferenceKobo: '-500000' }),
  stations: [
    {
      stationId: 'ikeja',
      name: 'Ikeja',
      lastSyncedAt: '2026-12-24T14:00:00Z',
      lateSync: false,
      cardAlertKobo: null,
      cardAmounts: null,
      totals: totals(),
      figures: dayFigures({ cashDifferenceKobo: '-500000' }),
    },
  ],
  totals: totals(),
  shifts: [shift()],
  ...more,
});

const device = (more: Partial<Device> = {}): Device =>
  ({
    id: 'dev',
    name: 'Phone',
    stationId: 'ajah',
    stationName: 'Ajah',
    createdAt: '2026-12-01T00:00:00Z',
    revokedAt: null,
    lastSyncedAt: '2026-12-24T08:58:00Z',
    clockOffsetMs: null,
    pendingUploads: null,
    appVersion: null,
    batteryPercent: null,
    ...more,
  }) as Device;

const data = (more: Partial<NeedsData> = {}): NeedsData => ({
  approvals: [],
  overview: null,
  devices: [],
  ...more,
});

describe('RPT-01 NOT-01 Needs you', () => {
  it('RPT-01 SHF-11 a count to decide is Review, with the size and where it was', () => {
    const [need] = needsOf(owner, data({ approvals: [approval()] }), [], NOW, false);
    expect(need).toMatchObject({
      kind: 'decide',
      title: 'Approve Musa Ibrahim’s shortage of ₦4,500',
      text: 'Pump 3, closed 19 Dec, 2:00 pm.',
      action: 'Review',
      shiftId: 'w1',
    });
    // Several stations: the station is named.
    expect(needsOf(owner, data({ approvals: [approval()] }), [], NOW, true)[0]!.text).toBe(
      'Ikeja, Pump 3, closed 19 Dec, 2:00 pm.',
    );
  });

  it('RPT-01 SHF-12 the owner’s Needs you also lists a shortage a station manager may approve', () => {
    // Product owner, 25 Dec 2026. The server's canDecide is the one place the rule lives.
    const within = approval({ band: 'manager', canDecide: true });
    expect(needsOf(owner, data({ approvals: [within] }), [], NOW, false)).toMatchObject([
      { kind: 'decide', title: 'Approve Musa Ibrahim’s shortage of ₦4,500', action: 'Review' },
    ]);
  });

  it('RPT-01 SHF-12 a count someone else decides, or one sent back, is not under Needs you', () => {
    const elsewhere = approval({ canDecide: false, waitingFor: 'owner' });
    const back = approval({
      waitingFor: 'recount',
      canDecide: false,
      declarations: [
        {
          ...approval().declarations[0]!,
          decision: {
            decision: 'reject',
            comment: 'Count again',
            decidedAt: '',
            decidedByName: null,
          },
        },
      ],
    });
    expect(needsOf(owner, data({ approvals: [elsewhere, back] }), [], NOW, false)).toEqual([]);
  });

  it('RPT-01 BR-SHF-03 a meter that does not follow the last one stays until it is marked seen', () => {
    const [need] = needsOf(owner, data(), [notification()], NOW, false);
    expect(need).toMatchObject({
      kind: 'meter',
      title: 'Pump 2 A opened 12.5 L above its last closing meter',
      action: 'Check',
      shiftId: 'o1',
      notificationIds: ['n1'],
    });
    expect(need!.text).toBe('Nozzle 2A opened at 1040.50; its last reading was 1028.00. 2:16 pm.');
    expect(
      needsOf(owner, data(), [notification({ meterGapMl: '-250' })], NOW, false)[0]!.title,
    ).toBe('Pump 2 A opened 0.25 L below its last closing meter');
    // A notification from before the nozzle was given: still says what happened.
    expect(
      needsOf(owner, data(), [notification({ meterNozzle: null })], NOW, false)[0]!.title,
    ).toBe('A nozzle opened 12.5 L above its last closing meter');
    // Seen (read) is gone.
    expect(
      needsOf(owner, data(), [notification({ readAt: '2026-12-24T14:00:00Z' })], NOW, false),
    ).toEqual([]);
    expect(unseenOf([notification(), notification({ id: 'n2', entityId: 'x' })], 'o1')).toEqual([
      'n1',
    ]);
  });

  it('RPT-09 BR-SHF-09 a shop till’s card difference is Check, on the Mart page at that till (PRD-GAPS 112)', () => {
    const view = overview({
      tillAlerts: [
        {
          tillId: 't1',
          stationId: 'ikeja',
          stationName: 'Ikeja',
          cashierName: 'Bola Ade',
          tradingDay: '2026-12-24',
          openedAt: '2026-12-24T06:00:00Z',
          cardAlertKobo: '-100000',
          cardAmounts: { terminalKobo: '140000', recordedKobo: '240000' },
        },
      ],
    });
    const needs = needsOf(owner, data({ overview: view }), [], NOW, false);
    expect(needs.map(({ title, text, href }) => [title, text, href])).toEqual([
      [
        'Card terminal is ₦1,000 below recorded card sales',
        'Terminal ₦1,400, recorded ₦2,400. Bola Ade’s shop till.',
        '/mart?station=ikeja&day=2026-12-24&till=t1',
      ],
    ]);
  });

  it('RPT-01 BR-SHF-09 a card difference above ₦500 is Check, on Shift reports at the station and day', () => {
    const view = overview({
      stations: [
        {
          ...overview().stations[0]!,
          cardAlertKobo: '-1200000',
          cardAmounts: { terminalKobo: '55800000', recordedKobo: '57000000' },
        },
      ],
      shifts: [
        shift({
          shiftId: 'c1',
          status: 'closed',
          cardAlertKobo: '60000',
          cardAmounts: { terminalKobo: '1010000', recordedKobo: '950000' },
          closedAt: '2026-12-24T12:00:00Z',
        }),
      ],
    });
    const needs = needsOf(owner, data({ overview: view }), [], NOW, false);
    expect(needs.map((need) => [need.title, need.href])).toEqual([
      [
        'Card terminal is ₦12,000 below recorded card sales',
        '/shift-reports?station=ikeja&day=2026-12-24',
      ],
      [
        'Card terminal is ₦600 above recorded card sales',
        '/shift-reports?station=ikeja&day=2026-12-24#shift-c1',
      ],
    ]);
    // Both amounts of the same check under the title.
    expect(needs.map((need) => need.text)).toEqual([
      'Terminal ₦558,000, recorded ₦570,000.',
      'Terminal ₦10,100, recorded ₦9,500. Halima Sani’s shift, Pump 2.',
    ]);
  });

  it('RPT-01 a station not synced for six hours is See devices, for someone who manages devices', () => {
    const devices = [
      device(),
      device({ id: 'old', lastSyncedAt: '2026-12-23T08:00:00Z' }),
      device({
        id: 'gone',
        revokedAt: '2026-12-20T00:00:00Z',
        lastSyncedAt: '2026-12-24T14:59:00Z',
      }),
      device({ id: 'never', stationId: 'lekki', stationName: 'Lekki', lastSyncedAt: null }),
      device({
        id: 'fresh',
        stationId: 'vi',
        stationName: 'VI',
        lastSyncedAt: '2026-12-24T14:00:00Z',
      }),
    ];
    const needs = needsOf(owner, data({ devices }), [], NOW, true);
    expect(needs.map((need) => need.title)).toEqual(['Ajah has not synced since 9:58 am']);
    expect(needs[0]).toMatchObject({ action: 'See devices', href: '/devices' });
    // Without device.register, no device is read and nothing is said.
    expect(needsOf(accountant, data({ devices }), [], NOW, true)).toEqual([]);
  });

  it('RPT-01 Needs you lists the oldest first and Home shows five, then See all', () => {
    const approvals = Array.from({ length: 6 }, (_, i) =>
      approval({ shiftId: `w${i}`, closedAt: `2026-12-2${3 - (i % 3)}T0${i}:00:00Z` }),
    );
    const needs = needsOf(owner, data({ approvals }), [notification()], NOW, false);
    expect(needs.map((need) => need.at)).toEqual([...needs.map((need) => need.at)].sort());
    const html = renderToStaticMarkup(
      <NeedsCard needs={needs} onShift={nothing} onSeeAll={nothing} />,
    );
    expect(html.match(/class="need"/g)).toHaveLength(5);
    expect(html).toContain('7 things to do');
    expect(html).toContain('See all 7');
    expect(needText(1)).toBe('1 thing to do');
  });

  it('RPT-01 with nothing to do, Needs you says so', () => {
    const html = renderToStaticMarkup(
      <NeedsCard needs={[]} onShift={nothing} onSeeAll={nothing} />,
    );
    expect(html).toContain('Nothing needs you now.');
    expect(html).toContain('All done');
    expect(renderToStaticMarkup(<NeedRows needs={[]} onGo={nothing} />)).toContain(
      'Nothing needs you now.',
    );
  });

  it('NFR-25 Review is the strong button, Check and See devices the plain one; each has words', () => {
    const needs = needsOf(
      owner,
      data({ approvals: [approval()], devices: [device()] }),
      [notification()],
      NOW,
      false,
    );
    const html = renderToStaticMarkup(
      <NeedsCard needs={needs} onShift={nothing} onSeeAll={nothing} />,
    );
    expect(html).toContain('<button type="button" class="btn">Review</button>');
    expect(html).toContain('<button type="button" class="btn alt">Check</button>');
    expect(html).toContain('<a class="btn alt" href="/devices">See devices</a>');
  });

  it('RPT-01 whenText says the time today and the day before it otherwise', () => {
    expect(whenText('2026-12-24T08:58:00Z', NOW)).toBe('9:58 am');
    expect(whenText('2026-12-19T13:00:00Z', NOW)).toBe('19 Dec, 2:00 pm');
  });
});

describe('RPT-01 RPT-14 Home figures', () => {
  it('RPT-01 the title names the one station, or all of them', () => {
    expect(homeTitle([{ name: 'Ikeja' }])).toBe('Ikeja today');
    expect(homeTitle([{ name: 'Ikeja' }, { name: 'Lekki' }])).toBe('All stations today');
  });

  it('RPT-01 the four figures: sales with its kobo apart, litres, the netted difference, open shifts', () => {
    const html = renderToStaticMarkup(<TodayFigures overview={overview()} several={false} />);
    expect(html).toContain('₦1,234,567<span class="big-kobo">.89</span>');
    expect(html).toContain('2,000.0 L');
    expect(html).toContain('Short ₦5,000<span class="big-kobo">.00</span>');
    expect(html).toContain('2 counted shifts, 1 waiting for a decision.');
    expect(html).toContain('Halima');
  });

  it('RPT-01 a long figure is whole, its kobo smaller, never rounded or cut, and sized to fit its card', () => {
    const short = renderToStaticMarkup(
      <TodayFigures
        overview={overview({
          totals: totals({ salesKobo: '12677889550', cashDifferenceKobo: '-123456789' }),
          figures: dayFigures({ cashDifferenceKobo: '-123456789' }),
        })}
        several={false}
      />,
    );
    expect(short).toContain('₦126,778,895<span class="big-kobo">.50</span>');
    expect(short).toContain(
      `<div class="big diff short" style="--fit:19.36">${renderToStaticMarkup(<Mark>▼</Mark>)}Short ₦1,234,567<span class="big-kobo">.89</span></div>`,
    );
    // --fit is the width in characters, the kobo counted at its smaller size; globals.css sizes by it.
    expect(renderToStaticMarkup(<BigFigure text="₦126,778,895.50" />)).toBe(
      '<div class="big" style="--fit:13.92">₦126,778,895<span class="big-kobo">.50</span></div>',
    );
    expect(renderToStaticMarkup(<BigFigure text="3" />)).toBe(
      '<div class="big" style="--fit:1.00">3</div>',
    );
  });

  it('RPT-01 an open shift recorded as totals and a late station make the totals incomplete', () => {
    const view = overview({
      totals: totals({ reportAtClose: 2 }),
      stations: [{ ...overview().stations[0]!, name: 'Ajah', lateSync: true }],
    });
    expect(incompleteNotes(view)).toEqual([
      '2 open shifts report at close.',
      'Ajah has not synced for six hours, so the total is incomplete.',
    ]);
    const html = renderToStaticMarkup(<TodayFigures overview={view} several={false} />);
    expect(html.match(/2 open shifts report at close\./g)).toHaveLength(2);
  });

  it('RPT-01 no counted shift is never ₦0.00', () => {
    const html = renderToStaticMarkup(
      <TodayFigures
        overview={overview({
          totals: totals({ countedShifts: 0, cashDifferenceKobo: '0' }),
          figures: dayFigures(),
        })}
        several={false}
      />,
    );
    expect(html).toContain('<div class="big-none">No shift counted yet</div>');
    expect(html).not.toContain('No difference');
  });

  it('RPT-01 RPT-13 a day nobody recorded a shift on has no ₦0.00 and no 0 litres', () => {
    const html = renderToStaticMarkup(
      <TodayFigures
        overview={overview({
          totals: totals({ countedShifts: 0, salesKobo: '0', fuels: [] }),
          figures: dayFigures({ fuelRecorded: false, shopKobo: null }),
        })}
        several={false}
      />,
    );
    expect(html.match(/<div class="big-none">Not recorded<\/div>/g)).toHaveLength(2);
    expect(html).toContain('Shop sales: Not recorded.');
    expect(html).not.toContain('₦0');
    expect(html).not.toContain('0 L');
  });

  it('RPT-01 open shifts by first name at one station, by station across several', () => {
    const view = overview({
      shifts: [
        shift(),
        shift({ shiftId: 'o2', attendantName: 'Samuel Okon' }),
        shift({ shiftId: 'o3', stationName: 'Lekki', attendantName: 'Emeka Obi' }),
        shift({ shiftId: 'c', status: 'closed', attendantName: 'Closed Person' }),
      ],
    });
    expect(openText(view, false)).toBe('Halima, Samuel and Emeka');
    expect(openText(view, true)).toBe('Ikeja 2, Lekki 1');
    expect(openText(overview({ shifts: [] }), false)).toBe('No shift is open now.');
  });

  it('RPT-01 litres: PMS ink, AGO amber, other litre fuels one slate part named, LPG never in litres', () => {
    const fuels: OverviewTotals['fuels'] = [
      ...totals().fuels,
      {
        productId: 'd',
        name: 'DPK',
        presetKey: 'DPK',
        unit: 'litre',
        soldMilli: '250000',
        valueKobo: '0',
      },
      {
        productId: 'x',
        name: 'Diesel Plus',
        presetKey: null,
        unit: 'litre',
        soldMilli: '250000',
        valueKobo: '0',
      },
      {
        productId: 'l',
        name: 'LPG',
        presetKey: 'LPG',
        unit: 'kg',
        soldMilli: '340500',
        valueKobo: '0',
      },
    ];
    const html = renderToStaticMarkup(<LitresCard totals={totals({ fuels })} notes={[]} />);
    expect(html).toContain('2,500.0 L');
    expect(html).toContain('class="litre-part fuel-pms" style="width:60.0%"');
    expect(html).toContain('class="litre-part fuel-ago" style="width:20.0%"');
    expect(html).toContain('class="litre-part fuel-other" style="width:20.0%"');
    expect(html).toContain('Other fuels: DPK 250.0 L, Diesel Plus 250.0 L');
    expect(html).toContain('LPG 340.5 kg, not in the litres.');
    // No LPG sold: no line for it.
    expect(renderToStaticMarkup(<LitresCard totals={totals()} notes={[]} />)).not.toContain('kg');
  });

  it('RPT-01 how customers paid: each method with its share to one decimal and amount, by integers', () => {
    const html = renderToStaticMarkup(<PaidCard paid={totals().paid} />);
    for (const text of ['Cash', '60.0%', '₦60,000.00', 'Card', '30.0%', 'Transfer', '10.0%'])
      expect(html).toContain(text);
    // A third each: the shares still add up to 100.0%.
    const thirds = renderToStaticMarkup(
      <PaidCard paid={{ cashKobo: '100', cardKobo: '100', transferKobo: '100' }} />,
    );
    expect(thirds.match(/\d+\.\d%/g)).toEqual([
      '33.4%',
      '33.4%',
      '33.3%',
      '33.3%',
      '33.3%',
      '33.3%',
    ]);
  });

  it('W023 someone with no page in the back office is told so', () => {
    expect(NOTHING_FOR_YOU).toBe('There is nothing for you in the back office yet.');
  });
});

describe('RPT-01 Today’s shifts on Home', () => {
  const row = (more: Partial<ShiftRow>): ShiftRow => ({
    ...shift(),
    tradingDay: '2026-12-24',
    ...more,
  });

  it('RPT-01 waiting first (largest shortage first), then open, then closed, newest first; six at most', () => {
    const rows = [
      row({ shiftId: 'closed-old', status: 'closed', openedAt: '2026-12-24T01:00:00Z' }),
      row({ shiftId: 'closed-new', status: 'closed', openedAt: '2026-12-24T09:00:00Z' }),
      row({ shiftId: 'open', status: 'open' }),
      row({ shiftId: 'small', status: 'pending_approval', varianceKobo: '-100000' }),
      row({ shiftId: 'large', status: 'pending_approval', varianceKobo: '-900000' }),
      row({ shiftId: 'c3', status: 'closed', openedAt: '2026-12-24T00:30:00Z' }),
      row({ shiftId: 'c4', status: 'closed', openedAt: '2026-12-24T00:10:00Z' }),
    ];
    expect(homeRows(rows, false).map((each) => each.shiftId)).toEqual([
      'large',
      'small',
      'open',
      'closed-new',
      'closed-old',
      'c3',
    ]);
  });

  it('RPT-01 an accountant’s row goes to the shift’s report', () => {
    const html = renderToStaticMarkup(
      <ShiftPhoneRow row={row({ shiftId: 'c1' })} owner={false} today="2026-12-24" onOpen={null} />,
    );
    expect(html).toContain('href="/shift-reports?station=ikeja&amp;day=2026-12-24#shift-c1"');
  });
});

describe('NOT-01 the notifications panel', () => {
  it('NOT-01 For information leaves out what Needs you shows and keeps the latest ten', () => {
    const needs = needsOf(owner, data({ approvals: [approval()] }), [], NOW, false);
    const inbox = [
      notification(),
      notification({ id: 'a', type: 'approval_requested', entityId: 'w1' }),
      notification({ id: 'b', type: 'approval_decided', entityId: 'w9' }),
      ...Array.from({ length: 12 }, (_, i) =>
        notification({ id: `l${i}`, type: 'long_shift', readAt: '2026-12-24T00:00:00Z' }),
      ),
    ];
    const info = forInformation(inbox, needs);
    expect(info).toHaveLength(10);
    expect(info[0]!.id).toBe('b');
    expect(info.some((item) => item.id === 'n1' || item.id === 'a')).toBe(false);
  });

  it('NOT-01 each row opens what it is about, and says when', () => {
    const html = renderToStaticMarkup(
      <InfoRows
        me={owner}
        items={[notification({ type: 'approval_decided' })]}
        now={NOW}
        onOpen={nothing}
      />,
    );
    expect(html).toContain('<button type="button" class="tap-row info-row">');
    expect(html).toContain('2:16 pm');
    expect(html).toContain('(new)');
  });

  it('NOT-01 SHF-11 a shift’s notification opens its panel on Shifts by its address', () => {
    expect(pageFor(owner, notification({ type: 'approval_requested' }))).toBe('/shifts?shift=o1');
    expect(pageFor(owner, notification())).toBe('/shifts?shift=o1');
    expect(pageFor(accountant, notification())).toBe('/shift-reports?station=ikeja#shift-o1');
    expect(pageFor(accountant, notification({ type: 'approval_requested' }))).toBeNull();
    expect(shiftHref('/', '?q=1', 's1')).toBe('/?q=1&shift=s1');
    expect(shiftHref('/shifts', 'show=waiting', 's1')).toBe('/shifts?show=waiting&shift=s1');
    expect(shiftHref('/devices', '?x=1', 's1')).toBe('/shifts?shift=s1');
  });

  it('NOT-03 WET-10 WET-04 a tank alert opens Tanks on its day, a short delivery Deliveries, a silent device Devices', () => {
    const tank = (type: NotificationItem['type'], tradingDay: string | null = '2026-12-16') =>
      notification({ type, entityType: 'tank', entityId: 't1', tradingDay });
    expect(pageFor(owner, tank('tank_low_level', null))).toBe('/tanks?station=ikeja');
    expect(pageFor(owner, tank('wetstock_variance'))).toBe('/tanks?station=ikeja&day=2026-12-16');
    expect(pageFor(accountant, tank('tank_negative_stock'))).toBe(
      '/tanks?station=ikeja&day=2026-12-16',
    );
    expect(
      pageFor(
        owner,
        notification({
          type: 'dip_missing',
          entityType: 'station',
          entityId: 'ikeja',
          tradingDay: '2026-12-16',
        }),
      ),
    ).toBe('/tanks?station=ikeja&day=2026-12-16');
    expect(
      pageFor(
        owner,
        notification({ type: 'delivery_short', entityType: 'delivery', entityId: 'd1' }),
      ),
    ).toBe('/deliveries?station=ikeja');
    const device = notification({
      type: 'device_not_synced',
      entityType: 'device',
      entityId: 'p1',
    });
    expect(pageFor(owner, device)).toBe('/devices');
    expect(pageFor(accountant, device)).toBeNull();
  });
});

describe('RPT-01 Home and Shifts load again in the background', () => {
  it('RPT-01 reloads on coming back to the tab and every 5 minutes while visible, not while hidden', () => {
    vi.useFakeTimers();
    try {
      let listener: (() => void) | null = null;
      const doc: VisibleDocument = {
        visibilityState: 'visible',
        addEventListener: (_type, fn) => {
          listener = fn;
        },
        removeEventListener: (_type, fn) => {
          if (listener === fn) listener = null;
        },
      };
      const refresh = vi.fn();
      const stop = watchVisible(doc, refresh, REFRESH_MS);
      expect(REFRESH_MS).toBe(300_000);
      vi.advanceTimersByTime(REFRESH_MS - 1);
      expect(refresh).toHaveBeenCalledTimes(0);
      vi.advanceTimersByTime(1);
      expect(refresh).toHaveBeenCalledTimes(1);

      doc.visibilityState = 'hidden';
      listener!();
      vi.advanceTimersByTime(REFRESH_MS * 3);
      expect(refresh).toHaveBeenCalledTimes(1);

      doc.visibilityState = 'visible';
      listener!();
      expect(refresh).toHaveBeenCalledTimes(2);

      stop();
      expect(listener).toBeNull();
      vi.advanceTimersByTime(REFRESH_MS * 2);
      expect(refresh).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
