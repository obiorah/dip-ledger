import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type {
  PlatformAddons,
  PlatformPlans,
  PlatformTenant,
  PlatformTenantDetail,
  PlatformSettings,
  ProviderSettings,
} from '@dip-ledger/contracts';
import { Scan, SignIn } from '../components/sign-in';
import { AddonsView } from '../components/addons';
import { AnnouncementsView } from '../components/announcements';
import { PrivacyRequestsView } from '../components/privacy-requests';
import { MetricsView } from '../components/metrics';
import { ContactList } from '../components/contacts';
import { PlansView, Preview, termsOfCoupon } from '../components/plans';
import { ProvidersView } from '../components/providers';
import { PlatformSettingsView } from '../components/settings';
import { TenantView } from '../components/tenant';
import { TenantList } from '../components/tenants';
import { ApiError, createApi, given } from '../lib/api';
import { addonTermsFrom, termsFrom } from '../lib/plans';
import { basisPoints, changeText, lastDayText, percent } from '../lib/text';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

const text = (element: React.ReactElement) =>
  renderToStaticMarkup(element)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');

const tenant: PlatformTenant = {
  id: 't1',
  name: 'Sunrise Energy',
  plan: 'Growth',
  planVersion: 1,
  status: 'trialing',
  stations: 2,
  users: 9,
  createdAt: '2027-01-01T09:00:00Z',
  lastActivityAt: '2027-01-02T09:00:00Z',
  trialEndsAt: '2027-01-31T23:00:00Z',
  trialsBefore: 0,
  verification: 'pending',
};
const detail = (over: Partial<PlatformTenantDetail> = {}): PlatformTenantDetail => ({
  ...tenant,
  rcNumber: 'RC 123',
  plannedStations: 4,
  suspended: null,
  sampleSince: null,
  interval: null,
  paidStations: null,
  periodEndsAt: null,
  cancelAtPeriodEnd: false,
  contacts: [
    {
      tenantId: 't1',
      tenantName: 'Sunrise Energy',
      plan: 'Growth',
      status: 'trialing',
      userId: 'u1',
      name: 'Ada',
      email: 'ada@example.com',
      roles: ['owner'],
      stations: [],
      phone: '+2348031234567',
      whatsapp: null,
      offers: 'unanswered',
      offersAt: null,
    },
  ],
  usage: { shifts: 12, sales: 340, devices: 2 },
  stationList: [],
  licences: [],
  bills: [],
  invoices: [],
  payments: [],
  coupon: null,
  support: { read: null, write: null },
  overrides: [],
  log: [],
  ...over,
});

it('ADM-01 asks for email and password first, with no way to sign up', () => {
  const page = text(<SignIn />);
  expect(page).toContain('Sign in');
  expect(page).toContain('Password');
  expect(page).not.toMatch(/sign up|create|register/i);
});

it('ADM-01 shows the key and the recovery codes when the code app is set up', () => {
  const page = text(
    <Scan
      uri="otpauth://totp/x?secret=ABC234"
      codes={['one-1', 'two-2']}
      onDone={() => undefined}
    />,
  );
  for (const part of ['ABC234', 'one-1', 'two-2', '6-digit code']) expect(page).toContain(part);
});

it('ADM-02 lists name, plan, status, stations, users, created, last activity, trial end and verification', () => {
  const page = text(
    <TenantList
      list={{ tenants: [tenant], total: 1, page: 1, pageSize: 50, plans: [] }}
      onPage={() => undefined}
    />,
  );
  for (const part of [
    'Sunrise Energy',
    'Growth v1',
    'On trial',
    '1 Jan 2027',
    '2 Jan 2027',
    '31 Jan 2027',
    'Waiting for a check',
  ])
    expect(page).toContain(part);
});

it('ADM-03 shows the owner, the use in counts and the billing of one business', () => {
  const page = text(<TenantView tenant={detail()} onChange={() => undefined} />);
  for (const part of ['ada@example.com', '12', '340', '2 (said 4 at sign-up)', 'No invoice yet'])
    expect(page).toContain(part);
});

it('ONB-02 a trial whose owner had trials before says so; nobody else is marked', () => {
  const marked = (over: Partial<PlatformTenantDetail>) =>
    text(<TenantView tenant={detail(over)} onChange={() => undefined} />);
  expect(marked({ trialsBefore: 2 })).toContain('This owner had 2 trials before');
  expect(marked({ trialsBefore: 1 })).toContain('This owner had 1 trial before');
  expect(marked({})).not.toContain('This owner had');
  expect(marked({ status: 'active', trialsBefore: 2 })).not.toContain('trials before');
});

it('ADM-02 ADM-03 contacts show both numbers as links a person presses, and never as verified', () => {
  const [owner] = detail().contacts;
  const manager = {
    ...owner!,
    userId: 'u2',
    name: 'Bola',
    roles: ['station_manager' as const],
    stations: ['Ikeja'],
    phone: 'ask my son',
    whatsapp: '+2348059876543',
    offers: 'yes' as const,
    offersAt: '2027-01-01T09:00:00Z',
  };
  const html = renderToStaticMarkup(
    <ContactList
      list={{ contacts: [owner!, manager], total: 2, page: 1, pageSize: 50, plans: [] }}
      onPage={() => undefined}
    />,
  );
  for (const part of [
    'href="tel:+2348031234567"',
    '0803 123 4567',
    'href="https://wa.me/2348059876543"',
    'ask my son (not a full number)',
    'Station manager at Ikeja',
    'Not answered, so no',
    'Yes, 1 Jan 2027',
    'not checked',
  ])
    expect(html).toContain(part);
  expect(html).not.toMatch(/verified/i);
});

it('ADM-04 a suspended business shows why and can be taken back; a paying one has no trial to extend', () => {
  const suspended = detail({
    status: 'suspended',
    interval: 'monthly',
    suspended: { at: '2027-01-05T09:00:00Z', reason: 'Fraud check' },
  });
  const page = text(<TenantView tenant={suspended} onChange={() => undefined} />);
  expect(page).toContain('Fraud check');
  expect(page).toContain('End the suspension');
  expect(page).not.toContain('Extend the trial');
  expect(text(<TenantView tenant={detail()} onChange={() => undefined} />)).toContain(
    'Extend the trial',
  );
});

it('ADM-06 the back office opens only while the owner lets support in', () => {
  const page = (support: PlatformTenantDetail['support']) =>
    text(<TenantView tenant={detail({ support })} onChange={() => undefined} />);
  expect(page({ read: null, write: null })).not.toContain('Open the back office');
  expect(page({ read: '2027-01-05T09:00:00Z', write: null })).toContain('Open the back office');
});

it('BIL-03 a transfer that is waited for shows its amount and reference', () => {
  const bills = [
    {
      id: 'b1',
      kind: 'subscribe',
      label: 'Starter, 2 stations',
      totalKobo: '86000000',
      dueAt: '2027-01-01T09:00:00Z',
      transferReference: 'DL-ABC',
    },
  ];
  const page = text(<TenantView tenant={detail({ bills })} onChange={() => undefined} />);
  expect(page).toContain('₦860,000.00');
  expect(page).toContain('DL-ABC');
});

it('ADM-09 says that nobody can pay while Dip Ledger’s own details are missing', () => {
  const settings: PlatformSettings = {
    trialDays: 45,
    signUpEmailsPerHour: 200,
    company: {
      legal_name: '',
      legal_address: '',
      tin: '',
      billing_email: '',
      support_phone: '',
      support_whatsapp: '',
      support_email: '',
      bank_name: '',
      bank_account_name: '',
      bank_account_number: '',
    },
    vatRates: [{ rateBp: 750, from: '2026-01-01T00:00:00Z', reason: 'Law', current: true }],
    minAppVersions: [],
  };
  const page = text(<PlatformSettingsView settings={settings} onChange={() => undefined} />);
  expect(page).toContain('Nobody can pay until');
  expect(page).toContain('7.5%');
  expect(page).toContain('Free trial');
});

describe('ADM-09 the payment and email settings', () => {
  const none = { source: 'none' as const, set: null, before: null };
  const settings = (over: Partial<ProviderSettings> = {}): ProviderSettings => ({
    changeable: true,
    paystack: {
      ...none,
      mode: null,
      publicKey: null,
      signingLast4: null,
      webhookUrl: 'https://api.example.com/billing/paystack/webhook',
      lastWebhookAt: null,
    },
    email: {
      ...none,
      host: null,
      port: null,
      user: null,
      senderName: null,
      senderAddress: null,
      replyTo: null,
      lastSentAt: null,
      lastFailure: null,
    },
    ...over,
  });
  const page = (value: ProviderSettings) =>
    text(<ProvidersView settings={value} onChange={() => undefined} />);

  it('ADM-09 shows a secret by its last characters, who set it, and the way back', () => {
    const shown = page(
      settings({
        paystack: {
          ...settings().paystack,
          source: 'console',
          mode: 'test',
          set: { at: '2027-01-01T10:00:00Z', by: 'ade@example.com', secretLast4: '4f2a' },
          before: {
            source: 'environment',
            text: 'the settings on the server',
            until: '2027-01-08T10:00:00Z',
          },
        },
      }),
    );
    expect(shown).toContain('Set on 1 Jan 2027 by ade@example.com, ends in 4f2a');
    expect(shown).toContain('Go back to the one before');
    expect(shown).toContain('https://api.example.com/billing/paystack/webhook');
  });

  it('ADM-09 says what works without a key, and where nothing can be kept shows no form', () => {
    expect(page(settings())).toContain('Bank transfer works');
    const closed = page(settings({ changeable: false }));
    expect(closed).toContain('cannot keep secrets yet');
    expect(closed).not.toContain('Check and save');
  });
});

it('ADM-09 reads and writes a rate in percent without a decimal number', () => {
  expect(['7.5', '10', '7.25', '0'].map(basisPoints)).toEqual([750, 1000, 725, 0]);
  expect(['', 'x', '7.555', '-1'].map(basisPoints)).toEqual([null, null, null, null]);
  expect([750, 1000, 725, 705].map(percent)).toEqual(['7.5%', '10%', '7.25%', '7.05%']);
});

it('ADM-11 an end at midnight shows the last day it works', () => {
  expect(lastDayText('2027-03-31T23:00:00Z')).toBe('31 Mar 2027');
  expect(lastDayText(null)).toBe('No end');
  expect(changeText({ after: { amountKobo: '4300000', rateBp: 750 } })).toBe(
    'amount: ₦43,000.00; rate: 7.5%',
  );
});

it('ADM-01 sends the console’s cookie, leaves empty filters out and passes on what the API says', async () => {
  const calls: [string, RequestInit][] = [];
  const answers = [
    new Response('{"tenants":[]}'),
    new Response('{"code":"CODE_USED","message":"Wait for the next one."}', { status: 401 }),
  ];
  const api = createApi(
    'https://api.test',
    vi.fn((url: string, init: RequestInit) => {
      calls.push([url, init]);
      return Promise.resolve(answers.shift()!);
    }) as unknown as typeof fetch,
  );
  await api.tenants({ plan: 'growth', q: '' });
  expect(calls[0]![0]).toBe('https://api.test/platform/tenants?plan=growth');
  expect(calls[0]![1].credentials).toBe('include');
  await expect(api.enterCode('123456')).rejects.toEqual(
    new ApiError(401, 'Wait for the next one.', 'CODE_USED'),
  );
  expect(given({ page: undefined, q: 'x' })).toEqual({ q: 'x' });
});

describe('ADM-05 ADM-10 the plans page', () => {
  const limits = {
    stations: null,
    users: '15',
    devices: '5',
    ai_monthly_cap_kobo: '500000',
    storage_gb: '5',
    api_calls_per_day: '0',
  };
  const plan = (over: object) => ({
    id: 'p1',
    key: 'starter',
    name: 'Starter',
    status: 'active' as const,
    versions: [
      {
        id: 'v1',
        version: 1,
        pricePerStationKobo: '4000000',
        features: { 'forecourt.shifts': true, 'mart.pos': false },
        limits,
        createdAt: '2027-01-01T09:00:00Z',
        paying: 3,
        others: 1,
      },
    ],
    ...over,
  });
  const data: PlatformPlans = {
    plans: [plan({}), plan({ id: 'p2', name: 'Pro', status: 'draft' })],
    changes: [],
    coupons: [
      {
        id: 'c1',
        code: 'PILOT50',
        kind: 'percent',
        percentBp: 5000,
        amountKobo: null,
        months: 6,
        maxRedemptions: null,
        redemptions: 2,
        endsAt: null,
        active: true,
      },
    ],
  };
  const fields = {
    price: '40,000',
    'feature:mart.pos': 'on',
    ...Object.fromEntries(Object.keys(limits).map((key) => [`limit:${key}`, 'unlimited'])),
  };

  it('BIL-13 ADM-12 shows what each add-on gives on each plan, and the cap it follows', () => {
    const addons: PlatformAddons = {
      plans: [
        { id: 'p1', name: 'Starter' },
        { id: 'p2', name: 'Growth' },
      ],
      addons: [
        {
          id: 'a1',
          name: 'AI',
          status: 'draft',
          versions: [
            {
              id: 'v1',
              version: 1,
              createdAt: '2027-01-01T09:00:00Z',
              subscribers: 0,
              terms: {
                pricePerStationKobo: '2500000',
                plans: [
                  { planId: 'p1', features: [], limits: { ai_monthly_cap_kobo: 'platform' } },
                  { planId: 'p2', features: ['mart.pos'], limits: { users: '5' } },
                ],
              },
            },
          ],
        },
      ],
      aiCaps: [
        {
          id: 'c1',
          valueKobo: '1000000',
          grandfather: false,
          reason: 'First',
          createdAt: '2027-01-01T09:00:00Z',
        },
      ],
    };
    const page = text(<AddonsView data={addons} onChange={() => undefined} />);
    for (const part of [
      'Starter AI use a month: the platform’s cap',
      'Growth Mart till · Users: 5 a station',
      '₦10,000.00 a station a month.',
      'Offer this add-on',
    ])
      expect(page).toContain(part);
    expect(page).not.toMatch(/Publish version/);
  });

  it('ADM-07 shows each month with what its rates are counted from, and nothing where there is nothing', () => {
    const month = {
      month: '2027-02',
      running: true,
      mrrKobo: '14000000',
      payingBusinesses: 2,
      activeBusinesses: 5,
      activeStations: 7,
      trialsEnded: 4,
      trialsConverted: 1,
      conversionBp: 2500,
      lostBusinesses: 1,
      logoChurnBp: 3333,
      lostKobo: '7000000',
      revenueChurnBp: 3333,
    };
    const january = { ...month, month: '2027-01', running: false, conversionBp: null };
    const page = text(<MetricsView data={{ months: [month, january] }} />);
    for (const part of [
      '₦140,000.00',
      'February 2027, so far',
      '25% (1 of 4)',
      '33.33% (1)',
      '33.33% (₦70,000.00)',
      'January 2027 ',
    ])
      expect(page).toContain(part);
  });

  it('ADM-08 lists the announcements with their days; only one that is not over can be stopped', () => {
    const row = {
      id: '1',
      kind: 'banner' as const,
      title: 'Offices closed',
      body: 'On Monday.',
      plan: null,
      startsAt: '2027-01-31T23:00:00.000Z',
      endsAt: '2027-02-03T23:00:00.000Z',
      state: 'shown' as const,
    };
    const shown = (state: 'shown' | 'ended') =>
      text(
        <AnnouncementsView
          data={{ plans: [{ id: 'p1', name: 'Growth' }], announcements: [{ ...row, state }] }}
          onChange={() => undefined}
        />,
      );
    for (const part of ['Every business', '1 Feb 2027 to 3 Feb 2027', 'Stop it', 'on Growth'])
      expect(shown('shown')).toContain(part);
    expect(shown('ended')).not.toContain('Stop it');
  });

  it('NFR-08 a request about personal data shows who, what and how long there is; an answered one who answered', () => {
    const asked = {
      id: '1',
      kind: 'erase' as const,
      personName: 'Bola Ade',
      contact: 'bola@example.com',
      business: null,
      details: null,
      receivedOn: '2027-01-02',
      dueOn: '2027-02-01',
      daysLeft: -1,
      addedBy: 'a@dipledger.com',
      answeredAt: null,
      answeredBy: null,
      answer: null,
    };
    const page = text(
      <PrivacyRequestsView
        data={{
          open: [asked, { ...asked, id: '2', daysLeft: 0 }, { ...asked, id: '3', daysLeft: 12 }],
          answered: [
            {
              ...asked,
              daysLeft: null,
              answeredAt: '2027-01-05T09:00:00Z',
              answeredBy: 'b@dipledger.com',
              answer: 'Removed.',
            },
          ],
        }}
        onChange={() => undefined}
      />,
    );
    for (const part of ['Remove their data', '1 Feb 2027', '1 day late', 'Today', '12 days left'])
      expect(page).toContain(part);
    expect(page).toContain('5 Jan 2027 by b@dipledger.com');
  });

  it('BIL-13 reads the form of an add-on: what is empty gives nothing, and a plan must be ticked', () => {
    const plans = [{ id: 'p1' }, { id: 'p2' }];
    const typed = {
      price: '25,000',
      'on:p2': 'on',
      'p1:limit:users': '9',
      'p2:feature:mart.pos': 'on',
      'p2:limit:users': '5',
      'p2:limit:ai_monthly_cap_kobo': 'Platform',
      'p2:limit:devices': '',
    };
    expect(addonTermsFrom(typed, plans)).toEqual({
      pricePerStationKobo: '2500000',
      plans: [
        {
          planId: 'p2',
          features: ['mart.pos'],
          limits: { users: '5', ai_monthly_cap_kobo: 'platform' },
        },
      ],
    });
    expect(() => addonTermsFrom({ price: '1' }, plans)).toThrow('at least one plan');
  });

  it('ADM-05 BIL-09 shows each plan with its versions, who is on it, and the coupons', () => {
    const page = text(<PlansView data={data} onChange={() => undefined} />);
    for (const part of [
      'Starter',
      'Offered',
      'Retire this plan',
      'Draft',
      'Offer this plan',
      '₦40,000.00',
      'Stations: unlimited',
      'Users: 15 a station',
      'PILOT50',
      '50%',
      '2 of any number',
    ])
      expect(page).toContain(part);
  });

  it('ADM-05 nothing can be published before the page has shown who it reaches', () => {
    const page = text(<PlansView data={data} onChange={() => undefined} />);
    expect(page).toContain('See who it reaches');
    expect(page).not.toMatch(/Publish version|Move them/);
  });

  it('ADM-05 BR-SUB-08 the preview names each business, when, and what it loses', () => {
    const page = text(
      <Preview
        result={{
          gains: [],
          losses: ['Users: 15 a station to 10 a station'],
          now: 0,
          renewal: 1,
          stays: 0,
          businesses: [
            {
              tenantId: 't1',
              name: 'Sunrise Energy',
              plan: 'Starter',
              version: 1,
              outcome: 'renewal',
              at: '2027-03-01T00:00:00Z',
              gains: [],
              losses: ['Users: 15 a station to 10 a station'],
            },
          ],
        }}
      />,
    );
    expect(page).toContain('0 within a minute, 1 at a renewal after 30 days’ notice, 0 not at all');
    expect(page).toContain('At the renewal on 1 Mar 2027');
  });

  it('BIL-12 BR-NUM the form becomes kobo and whole numbers, and an unread limit is refused', () => {
    expect(
      termsFrom({ ...fields, 'limit:users': '20', 'limit:ai_monthly_cap_kobo': '5,000' }),
    ).toEqual({
      pricePerStationKobo: '4000000',
      features: ['mart.pos'],
      limits: {
        stations: null,
        users: '20',
        devices: null,
        ai_monthly_cap_kobo: '500000',
        storage_gb: null,
        api_calls_per_day: null,
      },
    });
    for (const wrong of ['', '-1', '1.5', 'many'])
      expect(() => termsFrom({ ...fields, 'limit:users': wrong })).toThrow('Users');
    expect(() => termsFrom({ ...fields, price: 'x' })).toThrow('price');
  });

  it('BIL-09 a coupon is a percentage or an amount', () => {
    expect(termsOfCoupon({ kind: 'percent', value: '12.5' })).toEqual({ percentBp: 1250 });
    expect(termsOfCoupon({ kind: 'fixed', value: '5,000' })).toEqual({ amountKobo: '500000' });
    expect(() => termsOfCoupon({ kind: 'percent', value: '0' })).toThrow('percentage');
  });
});

it('ONB-05 ADM-03 a business says since when it has sample data, and nothing when it has none', () => {
  const page = (over: Partial<PlatformTenantDetail>) =>
    text(<TenantView tenant={detail(over)} onChange={() => undefined} />);
  expect(page({ sampleSince: '2027-01-01T09:00:00Z' })).toContain('Sample data');
  expect(page({})).not.toContain('Sample data');
});
