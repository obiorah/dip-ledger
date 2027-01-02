import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { BillingOverview } from '@dip-ledger/contracts';
import {
  AddAddon,
  Addons,
  Amounts,
  ComparePlans,
  Included,
  Invoices,
  methodsFor,
  OpenBill,
  OverPlan,
  gigabytes,
  overPlan,
  PlanNow,
  Support,
} from '../components/billing';
import { AnnouncementLine } from '../components/announcements';
import { bannerFor, planText } from '../components/plan-hint';
import { pageFor } from '../components/notifications';
import { PAGES } from '../lib/session';
import { layouts } from './layouts';

const plan = (key: string, name: string, kobo: string, users: string | null) => ({
  key,
  name,
  version: 2,
  pricePerStationKobo: kobo,
  features: { 'forecourt.shifts': true, 'mart.pos': key !== 'starter' },
  limits: { stations: null, users, devices: '4' },
});
const view = (over: Partial<BillingOverview> = {}): BillingOverview => ({
  support: { phone: '+2348031234567', whatsapp: null, email: 'help@example.com' },
  ready: true,
  transferReady: true,
  status: 'active',
  readOnly: false,
  readOnlyAt: '2027-02-07T23:00:00.000Z',
  graceDaysLeft: null,
  trialEndsAt: null,
  plan: { key: 'starter', name: 'Starter', version: 2, pricePerStationKobo: '4000000' },
  interval: 'monthly',
  stations: 2,
  paidStations: 2,
  periodStartedAt: '2026-12-31T23:00:00.000Z',
  periodEndsAt: '2027-01-31T23:00:00.000Z',
  cancelAtPeriodEnd: false,
  next: null,
  change: null,
  vatRateBp: 750,
  paymentMethod: { channel: 'card', brand: 'visa', last4: '4081', bank: null, expires: '12/2030' },
  coupon: null,
  nextPayment: {
    at: '2027-01-31T23:00:00.000Z',
    lines: [],
    netKobo: '8000000',
    vatRateBp: 750,
    vatKobo: '600000',
    totalKobo: '8600000',
  },
  features: { 'forecourt.shifts': true, 'mart.pos': false },
  viewOnly: [],
  storageBytes: '1234567890',
  limits: [
    { key: 'stations', allowed: null, used: '2' },
    { key: 'users', allowed: '30', used: '7' },
  ],
  addons: [],
  addonOffers: [],
  suspended: null,
  overrides: [],
  plans: [plan('starter', 'Starter', '4000000', '15'), plan('growth', 'Growth', '7000000', '40')],
  toPay: [],
  invoices: [],
  ...over,
});
const html = (element: React.ReactElement) =>
  renderToStaticMarkup(element)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');

describe('the billing page', () => {
  it('BIL-14 shows the plan with its version, the price plus VAT, the card and the next payment', () => {
    const text = html(<PlanNow view={view()} />);
    for (const part of [
      'Starter, version 2, paid monthly',
      '₦40,000.00 a station a month, plus VAT',
      'Visa ending 4081 (until 12/2030)',
      '₦86,000.00 with VAT, on 1 Feb 2027',
    ])
      expect(text).toContain(part);
  });

  it('BIL-13 BIL-14 lists the add-ons: what each gives and costs, what is coming, and what can be added', () => {
    const offer = { id: 'a1', name: 'AI', pricePerStationKobo: '2500000', gives: ['Reads papers'] };
    const held = {
      id: 'a2',
      name: 'Dispatch',
      version: 1,
      pricePerStationKobo: '1000000',
      gives: ['Trucks'],
      endsAt: null,
      change: {
        at: '2027-02-28T23:00:00.000Z',
        gains: [],
        losses: ['Price: ₦10,000.00 to ₦12,000.00 a station a month'],
      },
    };
    const shown = (over: Partial<BillingOverview>) =>
      html(
        <Addons
          view={view({ addons: [held], addonOffers: [offer], ...over })}
          onAdd={() => undefined}
          onStop={() => undefined}
        />,
      );
    for (const part of [
      'Dispatch Added',
      'Stop Dispatch',
      'Changes on 1 Mar 2027: Price: ₦10,000.00 to ₦12,000.00',
      'Reads papers',
      '₦25,000.00 plus VAT',
      'Add AI',
    ])
      expect(shown({})).toContain(part);
    expect(shown({ addons: [{ ...held, endsAt: '2027-01-31T23:00:00.000Z' }] })).toContain(
      'Keep Dispatch',
    );
    expect(shown({ status: 'trialing', interval: null })).toContain('Pay for a plan first');
    const adding = (ready: boolean) =>
      html(
        <AddAddon
          addon={offer}
          view={view({ ready })}
          busy={false}
          onPay={() => undefined}
          onClose={() => undefined}
        />,
      );
    expect(adding(true)).toContain('Saved card or account');
    expect(adding(false)).toContain('Online payment is not set up yet');
  });

  it('BIL-14 BR-SUB-05 shows a scheduled change with its date', () => {
    const text = html(
      <PlanNow
        view={view({
          next: {
            plan: { key: 'growth', name: 'Growth', version: 1, pricePerStationKobo: '7000000' },
            interval: 'annual',
          },
        })}
      />,
    );
    expect(text).toContain('Changes on 1 Feb 2027 To Growth, paid yearly');
  });

  it('BIL-14 lists every feature and limit with its use now, and compares the plans', () => {
    const included = layouts(renderToStaticMarkup(<Included view={view()} />));
    expect(included.desk).toMatch(/Mart till<\/td><td>Not included/);
    expect(included.desk).toMatch(/Users<\/td><td>30<\/td><td>7/);
    expect(included.desk).toMatch(/Stations<\/td><td>Unlimited<\/td><td>2/);
    const plans = html(<ComparePlans view={view()} onChoose={() => undefined} />);
    expect(plans).toContain('Your plan');
    expect(plans).toContain('Choose Growth');
    expect(plans).toContain('₦70,000.00 plus VAT');
  });

  it('BIL-07 a bill has VAT on its own line', () => {
    const text = html(
      <Amounts
        of={{
          lines: [{ label: 'Starter, 1 station', amountKobo: '4000000' }],
          netKobo: '4000000',
          vatRateBp: 750,
          vatKobo: '300000',
          totalKobo: '4300000',
        }}
      />,
    );
    expect(text).toContain('VAT, 7.5% ₦3,000.00');
    expect(text).toContain('Total ₦43,000.00');
  });

  it('BIL-03 offers a transfer for a yearly plan only, and nothing while payments are closed', () => {
    expect(methodsFor(view(), 'monthly')).toEqual(['saved', 'card', 'direct_debit']);
    expect(methodsFor(view(), 'annual')).toContain('transfer');
    expect(methodsFor(view({ ready: false, transferReady: false }), 'annual')).toEqual([]);
  });

  it('ADM-09 says that online payment is not set up yet, and a transfer still works', () => {
    const closed = view({ ready: false });
    expect(methodsFor(closed, 'annual')).toEqual(['transfer']);
    const bill = {
      id: 'b',
      kind: 'subscribe',
      interval: 'annual' as const,
      dueAt: '2027-01-31T23:00:00.000Z',
      lines: [],
      netKobo: '0',
      vatKobo: '0',
      totalKobo: '0',
      processing: false,
      lastFailure: null,
      transfer: null,
    };
    const text = html(<OpenBill bill={bill} view={closed} busy={false} onPay={() => undefined} />);
    expect(text).toContain('Bank transfer');
    expect(text).toContain('Online payment is not set up yet.');
  });

  it('ADM-09 shows the support details that are set, and nothing without them', () => {
    expect(html(<Support to={view().support} />)).toContain('Call 0803 123 4567');
    expect(html(<Support to={{ phone: null, whatsapp: null, email: null }} />)).toBe('');
  });

  it('BIL-05 a bill says why the last try failed, and a bill by transfer where to send the money', () => {
    const bill = {
      id: 'b',
      kind: 'renewal',
      interval: 'annual' as const,
      lines: [],
      netKobo: '100',
      vatKobo: '8',
      totalKobo: '108',
      dueAt: '2027-01-01T00:00:00.000Z',
      processing: false,
      lastFailure: 'Insufficient funds',
      transfer: {
        bankName: 'Test Bank',
        accountName: 'Test Platform Ltd',
        accountNumber: '0000000000',
        reference: 'DL-1A2B3C4D',
      },
    };
    const text = html(<OpenBill bill={bill} view={view()} busy={false} onPay={() => undefined} />);
    expect(text).toContain('did not go through: Insufficient funds');
    expect(text).toContain('Reference DL-1A2B3C4D');
    expect(html(<Invoices invoices={[]} onOpen={() => undefined} />)).toContain('invoice will be');
  });
});

describe('the plan outside the billing page', () => {
  const now = new Date('2027-01-28T09:00:00Z');
  const at = (status: string, readOnly = false) => ({
    status,
    readOnly,
    readOnlyAt: readOnly ? null : '2027-01-31T23:00:00.000Z',
  });

  it('BR-SUB-03 tells everyone that the business is read-only, and only the owner about money', () => {
    expect(bannerFor(at('read_only', true), false, now)?.text).toContain('Ask the owner');
    expect(bannerFor(at('read_only', true), true, now)?.text).not.toContain('Ask the owner');
    expect(bannerFor(at('past_due'), true, now)?.text).toContain('Pay before 1 Feb 2027');
    expect(bannerFor(at('past_due'), false, now)).toBeNull();
    expect(bannerFor(at('active'), true, now)).toBeNull();
  });

  it('ADM-04 a suspension is named as one, with its reason for the owner', () => {
    const suspended = { ...at('active', true), suspended: true };
    expect(bannerFor(suspended, false, now)?.text).toContain('has suspended this business');
    expect(bannerFor(suspended, false, now)?.text).not.toContain('pay');
    const text = html(<PlanNow view={view({ suspended: { reason: 'Fraud check' } })} />);
    expect(text).toContain('Suspended');
    expect(text).toContain('suspended this business: Fraud check.');
  });

  it('ADM-11 BR-SUB-11 the owner sees what Dip Ledger gives on top, until its last day', () => {
    const overrides = [
      { text: 'Users: 60 a station', reason: 'Agreed', expiresAt: '2027-03-31T23:00:00.000Z' },
      { text: 'Mart till', reason: 'Pilot', expiresAt: null },
    ];
    const text = html(<PlanNow view={view({ overrides })} />);
    expect(text).toContain('Users: 60 a station, until 31 Mar 2027 (Agreed)');
    expect(text).toContain('Mart till (Pilot)');
  });

  it('BIL-14 the storage used is beside the limit, and a full one is told', () => {
    expect(['0', '1', '340000000', '999000001', '1234567890'].map(gigabytes)).toEqual([
      '0 MB',
      '1 MB',
      '340 MB',
      '1 GB',
      '1.3 GB',
    ]);
    const limits = [{ key: 'storage_gb', allowed: '5', used: null }];
    expect(overPlan(view({ limits, storageBytes: '4999999999' })).storage).toBeNull();
    const full = view({ limits, storageBytes: '5000000000' });
    const text = html(<OverPlan view={full} />);
    expect(text).toContain('Storage: 5 GB now, 5 GB in your plan');
    expect(text).toContain('Every photo is kept, but a new one is not');
  });

  it('BR-SUB-09 the owner sees what is over the plan and how to solve it, and what can only be looked at', () => {
    const over = view({
      viewOnly: ['mart.pos'],
      limits: [
        { key: 'users', allowed: '15', used: '18' },
        { key: 'devices', allowed: '3', used: '3' },
        { key: 'stations', allowed: null, used: '4' },
      ],
    });
    expect(overPlan(over).limits.map(({ key }) => key)).toEqual(['users']);
    const text = html(<OverPlan view={over} />);
    for (const part of [
      'Users: 18 now, 15 in your plan',
      'All of them go on working',
      'Deactivate people who have left',
      'Mart till: not in your plan any more',
      'you can look at it and export it',
    ])
      expect(text).toContain(part);
    const plan = { ...at('active'), over: [{ key: 'users', used: '18', allowed: '15' }] };
    expect(bannerFor(plan, true, now)?.text).toContain('includes less than your business has');
    expect(bannerFor(plan, false, now)).toBeNull();
  });

  it('ADM-08 a banner stays and a release note can be put away; both are plain text', () => {
    const line = (kind: 'banner' | 'release_note') =>
      html(
        <AnnouncementLine
          item={{
            id: '1',
            kind,
            title: 'Offices closed',
            body: 'On <b>Monday</b>.',
            endsAt: '2027-01-31T23:00:00.000Z',
          }}
          onPutAway={() => undefined}
        />,
      );
    expect(line('banner')).toContain('Offices closed');
    expect(line('banner')).not.toContain('Put away');
    expect(line('release_note')).toContain('New in Dip Ledger: Offices closed');
    expect(line('release_note')).toContain('Put away');
  });

  it('BIL-05 the trial line comes in its last 7 days', () => {
    expect(bannerFor(at('trialing'), true, now)?.text).toContain('ends on 1 Feb 2027');
    expect(bannerFor(at('trialing'), true, new Date('2027-01-20T09:00:00Z'))).toBeNull();
  });

  it('BIL-08 at a limit it says what the plan includes', () => {
    expect(
      planText({
        plan: { key: 'growth', name: 'Growth', version: 1 },
        status: 'trialing',
        readOnly: false,
        readOnlyAt: null,
        features: {},
        limits: { stations: '3', users: '40', devices: null },
      }),
    ).toBe('Your trial includes 3 stations, 40 users and unlimited devices.');
  });

  it('BIL-14 is for who manages the subscription, and a billing notice opens it', () => {
    expect(PAGES.find((page) => page.href === '/billing')?.permission).toBe('subscription.manage');
    const me = {
      user: null,
      activeTenantId: 't',
      membershipId: 'm',
      businesses: [],
      roles: [],
      permissions: { 'subscription.manage': 'all' as const },
    };
    const item = {
      id: 'n',
      type: 'plan_payment_failed',
      title: '',
      body: '',
      detail: '',
      stationId: null,
      entityType: 'subscription',
      entityId: 's',
      tradingDay: null,
      meterGapMl: null,
      meterNozzle: null,
      createdAt: now.toISOString(),
      readAt: null,
    };
    expect(pageFor(me, item)).toBe('/billing');
    expect(pageFor({ ...me, permissions: {} }, item)).toBeNull();
  });
});
