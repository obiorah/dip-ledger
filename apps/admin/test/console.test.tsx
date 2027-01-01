import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type {
  PlatformTenant,
  PlatformTenantDetail,
  PlatformSettings,
  ProviderSettings,
} from '@dip-ledger/contracts';
import { Scan, SignIn } from '../components/sign-in';
import { ContactList } from '../components/contacts';
import { ProvidersView } from '../components/providers';
import { PlatformSettingsView } from '../components/settings';
import { TenantView } from '../components/tenant';
import { TenantList } from '../components/tenants';
import { ApiError, createApi, given } from '../lib/api';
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
  verification: 'pending',
};
const detail = (over: Partial<PlatformTenantDetail> = {}): PlatformTenantDetail => ({
  ...tenant,
  rcNumber: 'RC 123',
  plannedStations: 4,
  suspended: null,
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
