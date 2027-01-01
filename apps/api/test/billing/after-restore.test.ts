// NFR-11, BIL-02, BIL-04: a backup is put back to a moment before a payment. Paystack still knows the payment; the database
// does not. Nobody may be charged for it a second time, and it must count again.
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { BillingOverview } from '@dip-ledger/contracts';
import { createTestDatabase, withClient, type TestDatabase } from '@dip-ledger/db/testing';
import type { BillingWorker } from '../../src/billing/billing-worker.js';
import {
  addStation,
  billingWorkerOf,
  setPeriod,
  setPlatformDetails,
  useFakePaystack,
} from '../support/billing.js';
import { FakePaystack } from '../support/fake-paystack.js';
import { bootApp, createWorld, signIn, type ApiClient, type World } from '../support/world.js';

const DAY = 86_400_000;
const TABLES = [
  'billing_events',
  'billing_notices',
  'billing_invoices',
  'billing_payments',
  'billing_mandates',
  'billing_bills',
  'billing_authorizations',
  'subscription_addons',
  'subscriptions',
  'billing_schedule',
];

// Its own database: while payments are being checked, nobody on the whole platform is charged.
let database: TestDatabase;
let app: INestApplication;
let baseUrl: string;
let adminUrl: string;
let fake: FakePaystack;
let worker: BillingWorker;
let world: World;
let owner: ApiClient;

beforeAll(async () => {
  database = await createTestDatabase();
  adminUrl = database.adminUrl;
  process.env.DATABASE_URL = database.appUrl;
  process.env.DATABASE_CONSOLE_URL = database.consoleUrl;
  process.env.DATABASE_KEYS_URL = database.keysUrl;
  fake = await new FakePaystack().start();
  useFakePaystack(fake);
  await setPlatformDetails(adminUrl);
  ({ app, baseUrl } = await bootApp());
  worker = billingWorkerOf(app);
});
afterAll(async () => {
  await app?.close();
  await fake?.stop();
  await database?.drop();
});

const rows = <T extends object>(text: string, values: unknown[] = [world.tenantId]) =>
  withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);

/** What the database holds about one business's plan, to be put back later: what a restore does to it. */
async function backup(): Promise<() => Promise<void>> {
  const at = new Date(Date.now() - 1000).toISOString();
  const kept = new Map<string, unknown[]>();
  for (const table of TABLES)
    kept.set(
      table,
      (
        await rows<{ row: unknown }>(
          `SELECT to_jsonb(t) AS row FROM ${table} t WHERE tenant_id = $1`,
        )
      ).map(({ row }) => row),
    );
  return () =>
    withClient(adminUrl, async (admin) => {
      await admin.query(`SET session_replication_role = replica`);
      for (const table of TABLES) {
        await admin.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [world.tenantId]);
        await admin.query(
          `INSERT INTO ${table} SELECT * FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb)`,
          [JSON.stringify(kept.get(table))],
        );
      }
      // What infra/dokploy/restore.sh writes.
      await admin.query(
        `INSERT INTO platform_settings (key, value) VALUES ('paystack_unchecked_since', $1)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        [at],
      );
    });
}

const overview = async () => (await (await owner.get('/billing')).json()) as BillingOverview;
const webhook = (reference: string) => {
  const body = JSON.stringify(fake.event('charge.success', reference));
  return fetch(new URL('/billing/paystack/webhook', baseUrl), {
    method: 'POST',
    headers: FakePaystack.sign(body),
    body,
  });
};
const choose = async (interval = 'monthly') => {
  const response = await owner.post('/billing/plan', {
    planKey: 'growth',
    interval,
    method: 'card',
  });
  const body = (await response.json()) as { url?: string; code?: string };
  return { http: response.status, code: body.code, reference: body.url?.split('/').pop() ?? '' };
};
const payments = () =>
  rows<{ reference: string; status: string; surplus: boolean }>(
    'SELECT reference, status, surplus FROM billing_payments WHERE tenant_id = $1 ORDER BY started_at',
  );
const waiting = async () =>
  (
    await rows<{ value: string }>(
      `SELECT value FROM platform_settings WHERE key = 'paystack_unchecked_since'`,
      [],
    )
  )[0]?.value;
const due = () =>
  rows("UPDATE billing_schedule SET next_at = now() - interval '1 minute' WHERE tenant_id = $1");
const ours = () =>
  fake.charges.filter(({ reference }) => reference.includes(world.tenantId.replaceAll('-', '')));

/** On Growth with a saved card, its period over an hour ago. */
async function renewalDue() {
  const { reference } = await choose();
  fake.finish(reference, 'success');
  expect((await webhook(reference)).status).toBe(200);
  const endsAt = new Date(Date.now() - 3_600_000);
  await setPeriod(adminUrl, world.tenantId, {
    startsAt: new Date(endsAt.getTime() - 30 * DAY),
    endsAt,
  });
  await due();
}

beforeEach(async () => {
  fake.listFails = false;
  fake.nextCharge = 'success';
  world = await createWorld(adminUrl, { status: 'trialing' });
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
});

describe('after a backup was put back', () => {
  it('NFR-11 BIL-02 a renewal charged after that moment is booked again, and not charged twice', async () => {
    await renewalDue();
    const putBack = await backup();
    await worker.sweep();
    expect(ours()).toHaveLength(1);
    const before = await overview();
    const charged = ours()[0]!.reference;

    await putBack();
    expect((await payments()).map((each) => each.reference)).not.toContain(charged);
    await due();
    await worker.sweep();

    expect(ours()).toHaveLength(1);
    expect(await payments()).toContainEqual({
      reference: charged,
      status: 'succeeded',
      surplus: false,
    });
    const after = await overview();
    expect(after).toMatchObject({
      status: 'active',
      readOnly: false,
      periodEndsAt: before.periodEndsAt,
    });
    expect(after.invoices).toHaveLength(before.invoices.length);
    expect(after.invoices[0]!.totalKobo).toBe(before.invoices[0]!.totalKobo);
    expect(await waiting()).toBe('');
  });

  it('NFR-11 BIL-02 nobody is charged, and no plan runs out, while Paystack cannot be asked', async () => {
    await renewalDue();
    const putBack = await backup();
    await worker.sweep();
    await putBack();
    await due();
    fake.listFails = true;
    await expect(worker.sweep()).rejects.toThrow('Try again later');
    expect(ours()).toHaveLength(1);
    expect(await waiting()).not.toBe('');
    expect(await choose()).toMatchObject({ http: 409, code: 'PAYMENTS_BEING_CHECKED' });

    fake.listFails = false;
    await worker.sweep();
    expect(ours()).toHaveLength(1);
    expect((await overview()).status).toBe('active');
  });

  it('NFR-11 BIL-02 a direct debit that was under way is waited for, not charged again', async () => {
    await renewalDue();
    const putBack = await backup();
    fake.nextCharge = 'processing';
    await worker.sweep();
    const { reference } = ours()[0]!;
    await putBack();
    await due();
    await worker.sweep();
    expect(ours()).toHaveLength(1);
    expect(await payments()).toContainEqual({ reference, status: 'processing', surplus: false });
    fake.finish(reference, 'success');
    expect((await webhook(reference)).status).toBe(200);
    expect(await payments()).toContainEqual({ reference, status: 'succeeded', surplus: false });
  });

  it('NFR-11 BIL-04 a first plan and its card are there again', async () => {
    const putBack = await backup();
    const paid = await choose();
    fake.finish(paid.reference, 'success');
    await webhook(paid.reference);
    await putBack();
    expect((await overview()).status).toBe('trialing');
    await worker.sweep();
    expect(await overview()).toMatchObject({
      plan: { key: 'growth' },
      paymentMethod: { last4: '4081' },
    });
  });

  it('NFR-11 BIL-04 a page that was open at the restore and is paid on only later still counts', async () => {
    const putBack = await backup();
    const late = await choose();
    await putBack();
    await worker.sweep();
    expect(await payments()).toEqual([]);
    fake.finish(late.reference, 'success');
    expect((await webhook(late.reference)).status).toBe(200);
    expect(await payments()).toEqual([
      { reference: late.reference, status: 'succeeded', surplus: false },
    ]);
    expect(await overview()).toMatchObject({ plan: { key: 'growth' } });
  });

  it('NFR-11 BIL-04 a renewal paid again before the old payment was known is marked to be given back', async () => {
    await renewalDue();
    const putBack = await backup();
    await worker.sweep();
    const { reference } = ours()[0]!;
    await putBack();
    await rows(
      `UPDATE platform_settings SET value = '' WHERE key = 'paystack_unchecked_since'`,
      [],
    );
    await due();
    await worker.sweep();
    expect(ours()).toHaveLength(2); // What the check prevents.
    expect((await webhook(reference)).status).toBe(200);
    expect(await payments()).toContainEqual({ reference, status: 'succeeded', surplus: true });
  });

  it('NFR-11 BIL-06 a station that was added and paid for counts again', async () => {
    const { reference } = await choose();
    fake.finish(reference, 'success');
    await webhook(reference);
    await setPeriod(adminUrl, world.tenantId, {
      startsAt: new Date(Date.now() - 10 * DAY),
      endsAt: new Date(Date.now() + 20 * DAY),
    });
    await addStation(adminUrl, world.tenantId);
    await due();
    const putBack = await backup();
    await worker.sweep();
    expect(ours()).toHaveLength(1);
    await putBack();
    await due();
    await worker.sweep();
    expect(ours()).toHaveLength(1);
    expect((await overview()).paidStations).toBe(3);
  });

  it('NFR-11 BIL-02 a payment that cannot be booked costs the saved card, never a second charge', async () => {
    await renewalDue();
    const putBack = await backup();
    await worker.sweep();
    const { reference } = ours()[0]!;
    fake.transactions.get(reference)!.metadata = null;
    await putBack();
    await due();
    await worker.sweep();
    await due();
    await worker.sweep();
    expect(ours()).toHaveLength(1);
    expect((await overview()).paymentMethod).toBeNull();
    const log = await rows<{ after: unknown }>(
      `SELECT after FROM audit_log WHERE tenant_id = $1 AND action = 'billing.payment_unclear'`,
    );
    expect(log).toEqual([
      { after: { reference, amountKobo: expect.any(String), cardsForgotten: 1 } },
    ]);
  });

  it('BIL-04 a payment with a note that we did not write, or that belongs to another one, is never booked', async () => {
    const real = await choose();
    const copied = real.reference.replace(/.{20}$/, 'f'.repeat(20));
    const transaction = fake.transactions.get(real.reference)!;
    for (const metadata of [{ dip_ledger: 'v1.AAAA.AAAA.AAAA' }, transaction.metadata, null]) {
      fake.transactions.set(copied, {
        ...transaction,
        reference: copied,
        metadata,
        id: Math.floor(Math.random() * 1e9),
      });
      fake.finish(copied, 'success');
      expect((await webhook(copied)).status).toBe(200);
    }
    expect((await payments()).map((each) => each.reference)).toEqual([real.reference]);
    expect((await overview()).status).toBe('trialing');
  });

  it('BIL-02 what goes to Paystack with a payment can be read by nobody else', async () => {
    const { reference } = await choose();
    const sent = JSON.stringify(fake.transactions.get(reference)!.metadata);
    expect(sent).toMatch(/^\{"dip_ledger":"v1\./);
    expect(sent).not.toMatch(/growth|lines|kobo/i);
  });
});
