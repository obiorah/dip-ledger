// BIL-02, BIL-04 to BIL-07, BR-SUB-02 to BR-SUB-05 (ADR 0030), against real Postgres and a local stand-in for
// Paystack that signs its webhooks.
import type { INestApplication } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import type { BillingOverview } from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { lagosDate, lagosMidnight } from '@dip-ledger/domain';
import { color } from '@dip-ledger/ui';
import { BillingWorker } from '../../src/billing/billing-worker.js';
import { BillingService } from '../../src/billing/billing.service.js';
import { TENANT_DATABASE } from '../../src/database/database.module.js';
import { MailService, type MailMessage } from '../../src/mail/mail.service.js';
import { NotificationsService } from '../../src/notifications/notifications.service.js';
import {
  addStation,
  newStation,
  setPeriod,
  setPlatformDetails,
  useFakePaystack,
} from '../support/billing.js';
import { FakePaystack } from '../support/fake-paystack.js';
import { bootApp, createWorld, signIn, type ApiClient, type World } from '../support/world.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;
let fake: FakePaystack;
let billing: BillingService;
let worker: BillingWorker;
let mail: MailMessage[];
let world: World;
let owner: ApiClient;

beforeAll(async () => {
  adminUrl = inject('testDatabase').adminUrl;
  fake = await new FakePaystack().start();
  useFakePaystack(fake);
  await setPlatformDetails(adminUrl);
  ({ app, baseUrl, mail } = await bootApp());
  billing = app.get(BillingService);
  worker = new BillingWorker(
    app.get(TENANT_DATABASE),
    billing,
    app.get(MailService),
    app.get(NotificationsService),
  );
});
afterAll(async () => {
  await app?.close();
  await fake?.stop();
});

beforeEach(async () => {
  fake.nextCharge = 'success';
  fake.chargeDelayMs = 0;
  fake.charges.length = 0;
  world = await createWorld(adminUrl, { status: 'trialing' });
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
});

const rows = <T extends object>(text: string, values: unknown[] = [world.tenantId]) =>
  withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);
const overview = async () => (await (await owner.get('/billing')).json()) as BillingOverview;
const json = async <T>(response: Response) => (await response.json()) as T;
const payments = () =>
  rows<{ reference: string; status: string; method: string; surplus: boolean }>(
    'SELECT reference, status, method, surplus FROM billing_payments WHERE tenant_id = $1 ORDER BY started_at',
  );
const bills = () =>
  rows<{ kind: string; status: string; net_kobo: string; total_kobo: string }>(
    'SELECT kind, status, net_kobo, total_kobo FROM billing_bills WHERE tenant_id = $1 ORDER BY created_at, kind',
  );
const subscription = async () =>
  (
    await rows<{
      status: string;
      paid_stations: number;
      current_period_ends_at: Date;
      current_period_started_at: Date;
      billing_interval: string;
    }>('SELECT * FROM subscriptions WHERE tenant_id = $1')
  )[0]!;

/** Chooses a plan and gives the reference of the page Paystack opened. */
async function choose(planKey = 'starter', interval = 'monthly', method = 'card') {
  const response = await owner.post('/billing/plan', { planKey, interval, method });
  const body = await json<{ next: string; url?: string; code?: string }>(response);
  return { ...body, http: response.status, reference: body.url?.split('/').pop() ?? '' };
}
const webhook = (body: string, headers = FakePaystack.sign(body)) =>
  fetch(new URL('/billing/paystack/webhook', baseUrl), { method: 'POST', headers, body });
const event = (reference: string, name = 'charge.success') =>
  JSON.stringify(fake.event(name, reference));
/** Chooses a plan, pays on the page, and tells us by webhook. */
async function subscribe(planKey = 'starter', interval = 'monthly') {
  const { reference } = await choose(planKey, interval);
  fake.finish(reference, 'success');
  expect((await webhook(event(reference))).status).toBe(200);
  return reference;
}
/** On a paid Growth plan for 2 stations with a saved card, its period ending at `endsAt`. */
async function subscribed(endsAt: Date, startsAt = new Date(endsAt.getTime() - 30 * DAY)) {
  await subscribe('growth');
  await setPeriod(adminUrl, world.tenantId, { startsAt, endsAt });
}
const today = lagosMidnight(lagosDate(new Date()));
const daysAgo = (n: number) => new Date(today.getTime() - n * DAY);

describe('paying for a plan', () => {
  it('BIL-02 BIL-07 two Starter stations pay ₦86,000.00 on Paystack’s page, get the plan and an invoice', async () => {
    const chosen = await choose();
    expect(chosen.next).toBe('redirect');
    expect(fake.transactions.get(chosen.reference)).toMatchObject({
      amount: 8_600_000,
      currency: 'NGN',
      email: world.owner.email,
    });
    // Coming back from the page proves nothing: Paystack says it is not paid.
    expect(await json(await owner.post('/billing/returned'))).toEqual({ paid: false });
    expect((await overview()).status).toBe('trialing');

    fake.finish(chosen.reference, 'success');
    expect((await webhook(event(chosen.reference))).status).toBe(200);
    const after = await overview();
    expect(after).toMatchObject({
      status: 'active',
      readOnly: false,
      plan: { key: 'starter' },
      interval: 'monthly',
      paidStations: 2,
      toPay: [],
      paymentMethod: { channel: 'card', brand: 'visa', last4: '4081', expires: '12/2030' },
    });
    expect(after.invoices).toHaveLength(1);
    expect(after.invoices[0]).toMatchObject({ totalKobo: '8600000', vatKobo: '600000' });

    const pdf = await owner.get(`/billing/invoices/${after.invoices[0]!.id}/pdf`);
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    expect(
      Buffer.from(await pdf.arrayBuffer())
        .subarray(0, 5)
        .toString(),
    ).toBe('%PDF-');

    await worker.sendNotices(world.tenantId);
    await worker.sendNotices(world.tenantId);
    const sent = mail.filter((each) => each.to === world.owner.email && each.attachments);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toContain(after.invoices[0]!.number);
  });

  it('BIL-02 a plan paid for during the trial starts when the trial ends', async () => {
    const ends = new Date(today.getTime() + 10 * DAY + 5 * HOUR);
    await rows('UPDATE subscriptions SET trial_ends_at = $2 WHERE tenant_id = $1', [
      world.tenantId,
      ends,
    ]);
    await subscribe();
    expect(await subscription()).toMatchObject({
      status: 'active',
      current_period_started_at: new Date(today.getTime() + 10 * DAY),
    });
  });

  it('BIL-02 the code that charges a card is encrypted, and is in no answer, audit entry or event', async () => {
    const reference = await subscribe();
    const code = String(fake.transactions.get(reference)!.authorization.authorization_code);
    const [saved] = await rows<{ code_encrypted: string }>(
      'SELECT code_encrypted FROM billing_authorizations WHERE tenant_id = $1',
    );
    expect(saved!.code_encrypted).not.toContain(code);
    const everywhere = JSON.stringify([
      await overview(),
      await rows('SELECT * FROM audit_log WHERE tenant_id = $1'),
      await rows('SELECT * FROM billing_events WHERE tenant_id = $1'),
      await rows(
        'SELECT p.*, b.terms, b.lines FROM billing_payments p JOIN billing_bills b ON b.id = p.bill_id WHERE p.tenant_id = $1',
      ),
    ]);
    expect(everywhere).not.toContain(code);
  });

  it('BIL-02 a direct debit is charged once the bank has approved it, and counts once it has gone through', async () => {
    const chosen = await choose('starter', 'monthly', 'direct_debit');
    expect(chosen.next).toBe('redirect');
    await billing.run(world.tenantId);
    expect(fake.charges).toEqual([]);

    fake.mandates.get(chosen.reference)!.active = true;
    fake.nextCharge = 'processing';
    await billing.run(world.tenantId);
    expect(fake.charges).toHaveLength(1);
    expect((await overview()).status).toBe('trialing');
    expect((await overview()).toPay[0]).toMatchObject({ processing: true });
    // Nothing else can be started while the bank works on it.
    expect(await choose()).toMatchObject({ http: 409, code: 'PAYMENT_UNDER_WAY' });

    fake.finish(fake.charges[0]!.reference, 'success');
    await billing.run(world.tenantId);
    expect((await overview()).status).toBe('active');
    expect(fake.charges).toHaveLength(1);
  });

  it('BIL-02 pressing the button twice opens one payment', async () => {
    const first = await choose();
    const second = await choose();
    const open = (await payments()).filter((each) => each.status === 'started');
    expect(open.map((each) => each.reference)).toEqual([second.reference]);
    // The first page is still paid on: the money is noted as surplus or used, never lost or counted twice.
    for (const { reference } of [second, first]) {
      fake.finish(reference, 'success');
      await webhook(event(reference));
    }
    expect((await overview()).invoices).toHaveLength(1);
    expect((await payments()).filter((each) => each.surplus)).toHaveLength(1);
  });

  it('BR-SUB-04 a plan below what is used now cannot be chosen', async () => {
    await rows(
      `INSERT INTO devices (tenant_id, station_id, name, secret_hash)
       SELECT $1::uuid, $2, 'D' || n, 'x' || n || $1::uuid FROM generate_series(1, 200) n`,
      [world.tenantId, world.stationId],
    );
    expect(await choose()).toMatchObject({ http: 409, code: 'USAGE_ABOVE_PLAN' });
  });

  it('BR-SUB-04 the smaller plan can be chosen again once the use is back within it', async () => {
    await rows(
      `INSERT INTO devices (tenant_id, station_id, name, secret_hash)
       SELECT $1::uuid, $2, 'D' || n, 'y' || n || $1::uuid FROM generate_series(1, 200) n`,
      [world.tenantId, world.stationId],
    );
    expect(await choose()).toMatchObject({ http: 409, code: 'USAGE_ABOVE_PLAN' });
    await rows(`UPDATE devices SET revoked_at = now() WHERE tenant_id = $1 AND name LIKE 'D%'`);
    expect(await choose()).toMatchObject({ http: 200, next: 'redirect' });
  });

  it('BIL-01 only the owner sees or changes the billing', async () => {
    const manager = await signIn(baseUrl, world.manager.email, world.tenantId);
    expect((await manager.get('/billing')).status).toBe(403);
    expect(
      (await manager.post('/billing/plan', { planKey: 'starter', interval: 'monthly' })).status,
    ).toBe(403);
  });
});

describe('webhooks', () => {
  it('BIL-04 takes nothing without a right signature over the exact body', async () => {
    const { reference } = await choose();
    fake.finish(reference, 'success');
    const body = event(reference);
    expect((await webhook(body, FakePaystack.sign(body, 'whsec_wrong'))).status).toBe(401);
    expect((await webhook(`${body} `, FakePaystack.sign(body))).status).toBe(401);
    expect((await webhook(body, { 'content-type': 'application/json' })).status).toBe(401);
    expect((await overview()).status).toBe('trialing');
  });

  it('BIL-04 handles an event once, however often and however many at a time it comes', async () => {
    const { reference } = await choose();
    fake.finish(reference, 'success');
    const body = event(reference);
    const answers = await Promise.all(Array.from({ length: 6 }, () => webhook(body)));
    expect(answers.map((each) => each.status)).toEqual(Array(6).fill(200));
    expect((await overview()).invoices).toHaveLength(1);
    expect(await rows('SELECT 1 FROM billing_events WHERE tenant_id = $1')).toHaveLength(1);
  });

  it('BIL-04 a failure that arrives after the success changes nothing, and a late success still counts', async () => {
    const { reference } = await choose();
    fake.finish(reference, 'failed');
    const failed = event(reference, 'charge.failed');
    await webhook(failed);
    expect(await payments()).toMatchObject([{ status: 'failed' }]);
    fake.finish(reference, 'success');
    await webhook(event(reference));
    await webhook(failed);
    fake.finish(reference, 'failed');
    await webhook(event(reference, 'charge.updated'));
    expect(await payments()).toMatchObject([{ status: 'succeeded' }]);
    expect((await overview()).status).toBe('active');
  });

  it.each([
    ['amount', { amount: 8_599_900 }],
    ['currency', { currency: 'USD' }],
  ])('BIL-04 a wrong %s is never paid', async (_, change) => {
    const { reference } = await choose();
    fake.finish(reference, 'success', change);
    expect((await webhook(event(reference))).status).toBe(200);
    expect(await payments()).toMatchObject([{ status: 'mismatch' }]);
    expect(await overview()).toMatchObject({ status: 'trialing', invoices: [] });
    expect(
      await rows(
        "SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'billing.payment_mismatch'",
      ),
    ).toHaveLength(1);
  });

  it('BIL-04 a reference that is not ours, or of a business that is not here, is taken and left', async () => {
    const { reference } = await choose();
    const body = (ref: string) =>
      JSON.stringify({
        event: 'charge.success',
        data: { id: 1, status: 'success', reference: ref, amount: 8_600_000, currency: 'NGN' },
      });
    expect((await webhook(body('T123'))).status).toBe(200);
    expect((await webhook(body(`DL-${'0'.repeat(32)}-${'0'.repeat(20)}`))).status).toBe(200);
    expect((await webhook(body(`${reference.slice(0, -4)}ffff`))).status).toBe(200);
    expect((await overview()).status).toBe('trialing');
  });
});

describe('renewals', () => {
  it('BIL-02 BIL-10 charges the saved card when the period ends, for the stations there are now', async () => {
    await subscribed(today);
    for (let n = 0; n < 8; n++) await addStation(adminUrl, world.tenantId);
    await billing.run(world.tenantId);
    // 10 stations × 70,000 = 700,000; 10% off = 630,000; VAT 47,250.
    expect(fake.charges).toMatchObject([{ amount: 67_725_000, email: world.owner.email }]);
    expect(await subscription()).toMatchObject({
      status: 'active',
      paid_stations: 10,
      current_period_started_at: today,
    });
    expect((await overview()).invoices).toHaveLength(2);
    await billing.run(world.tenantId);
    expect(fake.charges).toHaveLength(1);
  });

  it('BIL-02 two workers at the same renewal charge it once', async () => {
    await subscribed(today);
    fake.chargeDelayMs = 150;
    await Promise.all(Array.from({ length: 5 }, () => billing.run(world.tenantId)));
    expect(fake.charges).toHaveLength(1);
    await billing.run(world.tenantId);
    expect(fake.charges).toHaveLength(1);
    expect((await subscription()).status).toBe('active');
    expect((await overview()).invoices).toHaveLength(2);
  });

  it('BIL-02 a charge whose answer was lost is looked up, not charged again', async () => {
    await subscribed(today);
    fake.nextCharge = 'lost_after';
    await billing.run(world.tenantId);
    expect(await subscription()).toMatchObject({ status: 'past_due' });
    fake.nextCharge = 'success';
    await billing.run(world.tenantId);
    expect(fake.charges).toHaveLength(1);
    expect((await subscription()).status).toBe('active');
  });

  it('BIL-02 a charge that never arrived is tried again only after Paystack says it has none', async () => {
    await subscribed(today);
    fake.nextCharge = 'lost_before';
    await billing.run(world.tenantId);
    fake.nextCharge = 'success';
    await billing.run(world.tenantId);
    // It may still be on its way.
    expect(fake.charges).toHaveLength(0);
    const later = new Date(Date.now() + 6 * 60_000);
    await billing.run(world.tenantId, later);
    expect((await payments()).at(-1)).toMatchObject({ status: 'failed' });
    await billing.run(world.tenantId, new Date(today.getTime() + 3 * DAY + HOUR));
    expect(fake.charges).toHaveLength(1);
  });

  it('BIL-02 stops charging when Paystack took a wrong amount', async () => {
    await subscribed(today);
    fake.nextCharge = 'wrong_amount';
    await billing.run(world.tenantId);
    fake.nextCharge = 'success';
    for (const day of [0, 3, 6])
      await billing.run(world.tenantId, new Date(Date.now() + day * DAY));
    expect(fake.charges).toHaveLength(1);
    expect((await overview()).invoices).toHaveLength(1);
  });

  it('BIL-05 BR-SUB-02 tries on days 0, 3 and 6, then is read-only on day 7 and asks for a new period', async () => {
    await subscribed(today);
    fake.nextCharge = 'failed';
    const at = (day: number) => new Date(today.getTime() + day * DAY + 12 * HOUR);
    const count = async (day: number) => {
      await billing.run(world.tenantId, at(day));
      return fake.charges.length;
    };
    expect(
      [await count(0), await count(1), await count(2)].concat([
        await count(3),
        await count(5),
        await count(6),
      ]),
    ).toEqual([1, 1, 1, 2, 2, 3]);
    expect((await subscription()).status).toBe('past_due');
    expect(await count(7)).toBe(3);
    expect((await subscription()).status).toBe('read_only');
    expect((await bills()).find((each) => each.kind === 'renewal')?.status).toBe('void');
  });

  it('BIL-05 a payment opens a read-only business at once, from that day', async () => {
    await subscribed(daysAgo(20));
    expect(await overview()).toMatchObject({ status: 'read_only', readOnly: true });
    expect((await owner.post('/stations', newStation())).status).toBe(403);
    await subscribe('growth');
    expect(await overview()).toMatchObject({ status: 'active', readOnly: false });
    expect((await subscription()).current_period_started_at).toEqual(today);
    expect((await owner.post('/stations', newStation())).status).toBe(201);
  });

  it('BIL-02 a plan that was chosen and not paid for is never charged to the saved card', async () => {
    await subscribed(daysAgo(20));
    await choose('growth');
    await billing.run(world.tenantId);
    await billing.run(world.tenantId, new Date(Date.now() + 4 * DAY));
    expect(fake.charges).toEqual([]);
  });

  it('BR-SUB-05 a cancelled plan runs to the end of its period and is not charged again', async () => {
    await subscribed(new Date(today.getTime() + 5 * DAY));
    expect((await owner.post('/billing/cancel', { cancelled: true })).status).toBe(200);
    await billing.run(world.tenantId);
    expect((await subscription()).status).toBe('active');
    await billing.run(world.tenantId, new Date(today.getTime() + 5 * DAY + HOUR));
    expect((await subscription()).status).toBe('cancelled');
    expect(fake.charges).toEqual([]);
  });

  it('BIL-02 a removed card is forgotten here and at Paystack', async () => {
    await subscribed(today);
    const removed = await owner.request('DELETE', '/billing/authorization');
    expect(await json(removed)).toMatchObject({ paymentMethod: null });
    expect(fake.deactivated).toHaveLength(1);
    await billing.run(world.tenantId);
    expect(fake.charges).toEqual([]);
  });
});

describe('changes in a period', () => {
  // 20 of 30 days left.
  const startsAt = daysAgo(10);
  const endsAt = new Date(today.getTime() + 20 * DAY);

  it('BIL-06 a new station pays for the days left, once', async () => {
    await subscribed(endsAt, startsAt);
    expect((await owner.post('/stations', newStation())).status).toBe(201);
    const due = await billing.claimDue(500);
    expect(due).toContain(world.tenantId);
    await billing.run(world.tenantId);
    await billing.run(world.tenantId);
    // 70,000 × 20/30 = 46,666.67; VAT 3,500.00.
    expect(fake.charges).toMatchObject([{ amount: 5_016_667 }]);
    expect((await subscription()).paid_stations).toBe(3);
  });

  it('BIL-06 a station that could not be charged is added to the renewal, and does not block the business', async () => {
    await subscribed(endsAt, startsAt);
    await addStation(adminUrl, world.tenantId);
    fake.nextCharge = 'failed';
    await billing.run(world.tenantId);
    expect((await overview()).readOnly).toBe(false);
    await billing.run(world.tenantId, new Date(endsAt.getTime() - DAY));
    fake.nextCharge = 'success';
    await billing.run(world.tenantId, new Date(endsAt.getTime() + HOUR));
    // 3 × 70,000 + 46,666.67 = 256,666.67; VAT 19,250.00.
    expect(fake.charges.at(-1)).toMatchObject({ amount: 27_591_667 });
    expect((await bills()).filter((each) => each.status === 'open')).toEqual([]);
  });

  it('BIL-06 an archived station costs less from the next renewal', async () => {
    await subscribed(endsAt, startsAt);
    await rows('UPDATE stations SET archived_at = now() WHERE id = $1', [world.otherStationId]);
    await billing.run(world.tenantId);
    expect(fake.charges).toEqual([]);
    await billing.run(world.tenantId, new Date(endsAt.getTime() + HOUR));
    expect(fake.charges).toMatchObject([{ amount: 7_525_000 }]);
  });

  it('BR-SUB-05 an upgrade is charged for the days left and counts at once', async () => {
    await subscribe('starter');
    await setPeriod(adminUrl, world.tenantId, { startsAt, endsAt });
    expect(await choose('growth', 'monthly', 'saved')).toMatchObject({ next: 'paid' });
    // 2 × 30,000 × 20/30 = 40,000; VAT 3,000.
    expect(fake.charges).toMatchObject([{ amount: 4_300_000 }]);
    expect(await overview()).toMatchObject({ plan: { key: 'growth' } });
    expect((await subscription()).current_period_ends_at).toEqual(endsAt);
  });

  it('BR-SUB-05 a downgrade and a yearly plan wait for the renewal, and can be taken back', async () => {
    await subscribed(endsAt, startsAt);
    expect(await choose('starter', 'annual')).toMatchObject({
      next: 'at_renewal',
      at: endsAt.toISOString(),
    });
    expect(await overview()).toMatchObject({
      plan: { key: 'growth' },
      next: { plan: { key: 'starter' }, interval: 'annual' },
    });
    await choose('growth', 'monthly');
    expect((await overview()).next).toBeNull();
    await choose('starter', 'annual');
    await billing.run(world.tenantId, new Date(endsAt.getTime() + HOUR));
    // 2 × 40,000 × 10 = 800,000; VAT 60,000.
    expect(fake.charges).toMatchObject([{ amount: 86_000_000 }]);
    expect(await overview()).toMatchObject({
      plan: { key: 'starter' },
      interval: 'annual',
      next: null,
    });
  });
});

describe('invoices', () => {
  it('BIL-07 numbers follow on without a gap or a double, also from payments at the same moment', async () => {
    const worlds = await Promise.all(
      Array.from({ length: 6 }, () => createWorld(adminUrl, { status: 'trialing' })),
    );
    const references: string[] = [];
    for (const each of worlds) {
      world = each;
      owner = await signIn(baseUrl, each.owner.email, each.tenantId);
      references.push((await choose()).reference);
    }
    for (const reference of references) fake.finish(reference, 'success');
    await Promise.all(references.map((reference) => webhook(event(reference))));
    // The cross-tenant tests, on the same database, put in invoices of their own with numbers far above.
    const all = await rows<{ number: string }>(
      `SELECT i.number FROM billing_invoices i, billing_invoice_counter c
        WHERE i.number <= c.last_number ORDER BY i.number`,
      [],
    );
    expect(all.length).toBeGreaterThanOrEqual(6);
    expect(all.map((row) => Number(row.number))).toEqual(all.map((_, index) => index + 1));
  });

  it('BIL-07 NFR-25 the PDF names both parties, the number and VAT at 7.5%, in Dip Ledger’s look', async () => {
    const details = { address: '5 Marina, Lagos', rcNumber: '4711', tin: 'TIN-BUYER' };
    expect((await owner.patch('/settings', details)).status).toBe(200);
    await subscribe();
    const [invoice] = (await overview()).invoices;
    // A PDF keeps its letters as drawings of a font, so what is written is read while it is drawn.
    const spies = (['text', 'registerFont', 'fill'] as const).map((method) =>
      vi.spyOn(PDFDocument.prototype, method),
    );
    const [texts, fonts, fills] = spies;
    try {
      expect((await owner.get(`/billing/invoices/${invoice!.id}/pdf`)).status).toBe(200);
      const written = texts!.mock.calls.map(([text]) => String(text));
      // Dip Ledger's own document: it is the seller, named before the business that pays.
      const seller = written.indexOf('Test Platform Ltd');
      expect(seller).toBeGreaterThan(written.indexOf('From'));
      expect(written.indexOf(world.name)).toBeGreaterThan(seller);
      expect(written).toEqual(
        expect.arrayContaining([
          'Invoice',
          invoice!.number,
          '1 Test Street, Lagos',
          'TIN TEST-TIN-1',
          '5 Marina, Lagos',
          'RC 4711',
          'TIN TIN-BUYER',
        ]),
      );
      const beside = (label: string) => written[written.indexOf(label) + 1];
      expect([beside('Total before VAT'), beside('VAT 7.5%'), beside('Total paid')]).toEqual([
        '₦80,000.00',
        '₦6,000.00',
        '₦86,000.00',
      ]);
      expect(fills!.mock.calls[0]![0]).toBe(color.amber);
      expect(fonts!.mock.calls.map(([, file]) => String(file).split('/').pop())).toEqual(
        expect.arrayContaining(['plus-jakarta-sans-700.ttf', 'inter-400.ttf']),
      );
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('BIL-07 an invoice never changes, and its number cannot be moved', async () => {
    await subscribe();
    await expect(
      rows('UPDATE billing_invoices SET total_kobo = 0 WHERE tenant_id = $1'),
    ).rejects.toThrow();
    await expect(rows('DELETE FROM billing_invoices WHERE tenant_id = $1')).rejects.toThrow();
    for (const wrong of ['last_number + 2', 'last_number - 1', '0'])
      await expect(
        rows(`UPDATE billing_invoice_counter SET last_number = ${wrong}`, []),
      ).rejects.toThrow();
  });
});

it('BIL-02 each business that is due is given to one worker', async () => {
  await rows('UPDATE billing_schedule SET next_at = now() - interval $$1 hour$$', []);
  const claims = await Promise.all(Array.from({ length: 4 }, () => billing.claimDue(1000)));
  const all = claims.flat();
  expect(all.length).toBeGreaterThan(0);
  expect(new Set(all).size).toBe(all.length);
});
