// BIL-03, BIL-05, BIL-09, BIL-14: what the billing page shows and does, and what the owner is told, against real
// Postgres and a local stand-in for Paystack.
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vitest';
import type { BillingOverview, BillingQuote } from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { lagosDate, lagosMidnight } from '@dip-ledger/domain';
import { BillingService } from '../../src/billing/billing.service.js';
import { addStation, setPeriod, setPlatformDetails, useFakePaystack } from '../support/billing.js';
import { FakePaystack } from '../support/fake-paystack.js';
import { bootApp, createWorld, signIn, type ApiClient, type World } from '../support/world.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const today = lagosMidnight(lagosDate(new Date()));

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;
let fake: FakePaystack;
let billing: BillingService;
let world: World;
let owner: ApiClient;

beforeAll(async () => {
  adminUrl = inject('testDatabase').adminUrl;
  fake = await new FakePaystack().start();
  useFakePaystack(fake);
  await setPlatformDetails(adminUrl);
  await withClient(adminUrl, (admin) =>
    admin.query(
      `INSERT INTO platform_settings (key, value) VALUES ('bank_name', 'Test Bank'),
         ('bank_account_name', 'Test Platform Ltd'), ('bank_account_number', '0000000000')
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ),
  );
  ({ app, baseUrl } = await bootApp());
  billing = app.get(BillingService);
});
afterAll(async () => {
  await app?.close();
  await fake?.stop();
});
beforeEach(async () => {
  fake.nextCharge = 'success';
  fake.charges.length = 0;
  world = await createWorld(adminUrl, { status: 'trialing' });
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
});

const rows = <T extends object>(text: string, values: unknown[] = [world.tenantId]) =>
  withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);
const json = async <T>(response: Response) => (await response.json()) as T;
const overview = async () => json<BillingOverview>(await owner.get('/billing'));
const quote = async (planKey: string, interval: string, coupon?: string) =>
  json<BillingQuote>(await owner.post('/billing/quote', { planKey, interval, coupon }));
const choose = async (body: object) =>
  json<{ next?: string; code?: string; url?: string; totalKobo?: string }>(
    await owner.post('/billing/plan', { planKey: 'starter', interval: 'monthly', ...body }),
  );
async function pay(body: object) {
  const reference = (await choose(body)).url!.split('/').pop()!;
  fake.finish(reference, 'success');
  expect(await json(await owner.post('/billing/returned'))).toEqual({ paid: true });
}
const coupon = async (
  values: Partial<Record<'kind' | 'bp' | 'kobo' | 'months' | 'max', unknown>>,
) => {
  const code = `C-${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
  await rows(
    `INSERT INTO coupons (code, kind, percent_bp, amount_kobo, months, max_redemptions)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      code,
      values.kind ?? 'percent',
      values.kind === 'fixed' ? null : (values.bp ?? 5_000),
      values.kobo ?? null,
      values.months ?? 6,
      values.max ?? null,
    ],
  );
  return code;
};
const told = async (type: string) =>
  await rows<{ params: Record<string, string>; channels: string[] }>(
    `SELECT n.params, array_agg(d.channel ORDER BY d.channel) AS channels
         FROM notifications n JOIN notification_deliveries d ON d.notification_id = n.id
        WHERE n.tenant_id = $1 AND n.type = $2 GROUP BY n.id ORDER BY n.created_at`,
    [world.tenantId, type],
  );

it('BIL-14 shows the plan, its version, what it includes with the usage now, and the plans to compare', async () => {
  const page = await overview();
  expect(page).toMatchObject({
    ready: true,
    plan: { key: 'growth', version: 1 },
    addons: [],
    nextPayment: null,
    features: { 'forecourt.shifts': true, 'mart.pos': true },
  });
  expect(page.limits.find((each) => each.key === 'stations')).toEqual({
    key: 'stations',
    allowed: '3',
    used: '2',
  });
  expect(page.plans.map((plan) => [plan.key, plan.pricePerStationKobo])).toEqual([
    ['starter', '4000000'],
    ['growth', '7000000'],
    ['enterprise', '10000000'],
  ]);
  expect(page.plans[0]!.limits.users).toBe('15');
});

it('BIL-14 a quote is what the payment then asks, and makes nothing', async () => {
  const code = await coupon({});
  const before = await rows('SELECT * FROM billing_bills WHERE tenant_id = $1');
  const quoted = await quote('starter', 'quarterly', code.toLowerCase());
  // 2 stations x ₦40,000 x 3 months, 5% off, then half: ₦114,000 and ₦8,550 VAT.
  expect(quoted).toMatchObject({ when: 'now', netKobo: '11400000', vatKobo: '855000' });
  expect(await rows('SELECT * FROM billing_bills WHERE tenant_id = $1')).toEqual(before);
  expect(await rows('SELECT redemptions FROM coupons WHERE code = $1', [code])).toEqual([
    { redemptions: 0 },
  ]);
  const { url } = await choose({ interval: 'quarterly', coupon: code });
  expect(fake.transactions.get(url!.split('/').pop()!)!.amount).toBe(Number(quoted.totalKobo));
});

it('BIL-09 a 50% coupon for 6 months halves six months and no more', async () => {
  const code = await coupon({});
  await pay({ interval: 'quarterly', coupon: code });
  expect((await overview()).coupon).toMatchObject({ code, monthsLeft: 3 });
  // A station added in this period gets the period's discount too.
  await setPeriod(adminUrl, world.tenantId, {
    startsAt: today,
    endsAt: new Date(today.getTime() + 90 * DAY),
    interval: 'quarterly',
  });
  await addStation(adminUrl, world.tenantId);
  await billing.run(world.tenantId);
  expect(fake.charges.at(-1)!.amount).toBe(6_127_500);
  // The second quarter uses the other three months; the third is at full price.
  const end = new Date(today.getTime() + 90 * DAY);
  await billing.run(world.tenantId, new Date(end.getTime() + HOUR));
  expect(fake.charges.at(-1)!.amount).toBe(18_382_500);
  const [now] = await rows<{ current_period_ends_at: Date }>(
    'SELECT current_period_ends_at FROM subscriptions WHERE tenant_id = $1',
  );
  await billing.run(world.tenantId, new Date(now!.current_period_ends_at.getTime() + HOUR));
  expect(fake.charges.at(-1)!.amount).toBe(36_765_000);
  // Used once, it cannot come back.
  expect(await choose({ coupon: code })).toMatchObject({ code: 'COUPON_USED' });
});

it('BIL-09 a coupon that is unknown, over, used up, or a second one is refused, and counts nobody', async () => {
  expect(await choose({ coupon: 'NOPE-1' })).toMatchObject({ code: 'COUPON_NOT_VALID' });
  const over = await coupon({});
  await rows(`UPDATE coupons SET ends_at = now() - interval '1 day' WHERE code = $1`, [over]);
  expect(await choose({ coupon: over })).toMatchObject({ code: 'COUPON_NOT_VALID' });

  const once = await coupon({ kind: 'fixed', kobo: 1_000_000, months: 1, max: 1 });
  const other = await createWorld(adminUrl, { status: 'trialing' });
  const them = await signIn(baseUrl, other.owner.email, other.tenantId);
  const body = { planKey: 'starter', interval: 'monthly', coupon: once };
  const both = await Promise.all([
    owner.post('/billing/plan', body),
    them.post('/billing/plan', body),
  ]);
  expect(both.map((each) => each.status).sort()).toEqual([200, 409]);
  expect(await rows('SELECT redemptions FROM coupons WHERE code = $1', [once])).toEqual([
    { redemptions: 1 },
  ]);
  const winner = both[0]!.status === 200 ? owner : them;
  const second = await winner.post('/billing/plan', { ...body, coupon: await coupon({}) });
  expect(await json(second)).toMatchObject({ code: 'COUPON_IN_USE' });
});

it('BIL-03 a yearly plan is paid by transfer once the platform says the whole amount came', async () => {
  expect(await choose({ method: 'transfer' })).toMatchObject({ code: 'TRANSFER_YEARLY_ONLY' });
  const chosen = await choose({ interval: 'annual', method: 'transfer' });
  // 2 stations x ₦40,000 x 10 months, plus VAT.
  expect(chosen).toMatchObject({ next: 'transfer', totalKobo: '86000000' });
  const [bill] = (await overview()).toPay;
  expect(bill!.transfer).toMatchObject({ bankName: 'Test Bank', reference: expect.any(String) });

  const by = { adminId: world.owner.userId, email: 'admin@example.com' };
  const received = (amountKobo: bigint, now?: Date) =>
    billing.transferReceived(
      world.tenantId,
      bill!.id,
      { amountKobo, by, bankReference: 'FT-1' },
      now,
    );
  await expect(received(85_999_999n)).rejects.toMatchObject({
    response: { code: 'WRONG_AMOUNT' },
  });
  expect((await overview()).status).toBe('trialing');
  // It came long after the trial: the year starts that day.
  const late = new Date(today.getTime() + 60 * DAY + HOUR);
  await received(86_000_000n, late);
  const [period] = await rows<{ current_period_started_at: Date }>(
    'SELECT current_period_started_at FROM subscriptions WHERE tenant_id = $1',
  );
  expect(period!.current_period_started_at).toEqual(new Date(today.getTime() + 60 * DAY));
  expect((await overview()).invoices).toHaveLength(1);
  await expect(received(86_000_000n)).rejects.toMatchObject({
    response: { code: 'BILL_NOT_WAITING' },
  });
});

it('BIL-03 a saved card is not charged for a renewal that is being paid by transfer', async () => {
  await pay({ interval: 'annual' });
  await setPeriod(adminUrl, world.tenantId, {
    startsAt: new Date(today.getTime() - 365 * DAY),
    endsAt: today,
    interval: 'annual',
  });
  fake.nextCharge = 'failed';
  await billing.run(world.tenantId, new Date(today.getTime() + HOUR));
  expect(fake.charges).toHaveLength(1);
  expect(await json(await owner.post('/billing/pay', { method: 'transfer' }))).toMatchObject({
    next: 'transfer',
  });
  await billing.run(world.tenantId, new Date(today.getTime() + 3 * DAY + HOUR));
  expect(fake.charges).toHaveLength(1);
});

it('BIL-05 tells the owner by email and in the app on days 0, 3 and 6, and when it is read-only, once each', async () => {
  await pay({});
  await setPeriod(adminUrl, world.tenantId, {
    startsAt: new Date(today.getTime() - 30 * DAY),
    endsAt: today,
  });
  fake.nextCharge = 'failed';
  const counts: number[] = [];
  for (const day of [0, 0, 1, 3, 4, 6, 7, 8]) {
    await billing.run(world.tenantId, new Date(today.getTime() + day * DAY + HOUR));
    counts.push((await told('plan_payment_failed')).length);
  }
  expect(counts).toEqual([1, 1, 1, 2, 2, 3, 3, 3]);
  const notices = await told('plan_payment_failed');
  expect(notices.map((each) => each.params.daysLeft)).toEqual(['7', '4', '1']);
  expect(notices[0]!.params.failure).toBeTruthy();
  expect(notices[0]!.channels).toEqual(expect.arrayContaining(['email', 'in_app']));
  expect(await told('plan_read_only')).toHaveLength(1);
});

it('BIL-05 tells the owner 7 days and 1 day before the trial ends', async () => {
  const ends = new Date(today.getTime() + 20 * DAY);
  await rows('UPDATE subscriptions SET trial_ends_at = $2 WHERE tenant_id = $1', [
    world.tenantId,
    ends,
  ]);
  const counts: number[] = [];
  for (const before of [10, 7, 5, 1, 0.5]) {
    await billing.run(world.tenantId, new Date(ends.getTime() - before * DAY));
    counts.push((await told('trial_ending')).length);
  }
  expect(counts).toEqual([0, 1, 1, 2, 2]);
});
