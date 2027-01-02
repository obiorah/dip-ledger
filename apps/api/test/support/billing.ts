import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { withClient } from '@dip-ledger/db/testing';
import { AfterRestore } from '../../src/billing/after-restore.js';
import { BillingWorker } from '../../src/billing/billing-worker.js';
import { BillingService } from '../../src/billing/billing.service.js';
import { Paystack } from '../../src/billing/paystack.js';
import { TENANT_DATABASE } from '../../src/database/database.module.js';
import { MailService } from '../../src/mail/mail.service.js';
import { NotificationsService } from '../../src/notifications/notifications.service.js';
import { CONSOLE_DATABASE } from '../../src/platform/console-database.js';
import { ProviderKeys } from '../../src/providers/provider-keys.js';
import { FAKE_SECRET_KEY, FAKE_WEBHOOK_SECRET, type FakePaystack } from './fake-paystack.js';

/** Points the app at the fake, before it starts. */
export function useFakePaystack(fake: FakePaystack): void {
  process.env.PAYSTACK_URL = fake.url;
  process.env.PAYSTACK_SECRET_KEY = FAKE_SECRET_KEY;
  process.env.PAYSTACK_WEBHOOK_SECRETS = FAKE_WEBHOOK_SECRET;
  process.env.BILLING_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
}

/** What apps/worker runs, on the services of the app under test. */
export const billingWorkerOf = (app: INestApplication): BillingWorker =>
  new BillingWorker(
    app.get(TENANT_DATABASE),
    app.get(BillingService),
    app.get(MailService),
    app.get(NotificationsService),
    new AfterRestore(
      app.get(CONSOLE_DATABASE),
      app.get(ProviderKeys),
      app.get(Paystack),
      app.get(BillingService),
    ),
  );

/** ADM-09, with test values: nothing can be paid before these are set. */
export const setPlatformDetails = (adminUrl: string) =>
  withClient(adminUrl, (admin) =>
    admin.query(
      `INSERT INTO platform_settings (key, value) VALUES
         ('legal_name', 'Test Platform Ltd'), ('legal_address', '1 Test Street, Lagos'), ('tin', 'TEST-TIN-1')
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ),
  );

/** Puts a business on a paid period, without paying for it. */
export const setPeriod = (
  adminUrl: string,
  tenantId: string,
  period: { startsAt: Date; endsAt: Date; stations?: number; interval?: string },
) =>
  withClient(adminUrl, (admin) =>
    admin.query(
      `UPDATE subscriptions SET status = 'active', billing_interval = $2, paid_stations = $3,
              anchor_day = extract(day FROM $4::timestamptz AT TIME ZONE 'Africa/Lagos'),
              current_period_started_at = $4, current_period_ends_at = $5
        WHERE tenant_id = $1`,
      [
        tenantId,
        period.interval ?? 'monthly',
        period.stations ?? 2,
        period.startsAt,
        period.endsAt,
      ],
    ),
  );

/** A business on a plan version of its own, below the real ones, with these features and no limits. */
export async function planWith(
  adminUrl: string,
  tenantId: string,
  features: Record<string, boolean>,
): Promise<void> {
  await withClient(adminUrl, async (admin) => {
    const version = randomUUID();
    await admin.query(
      `INSERT INTO plan_versions (id, plan_id, version, price_per_station_kobo)
       VALUES ($1, '00000000-0000-4000-8000-000000000001',
               (SELECT min(version) - 1 FROM plan_versions WHERE plan_id = '00000000-0000-4000-8000-000000000001'), 0)`,
      [version],
    );
    for (const [key, enabled] of Object.entries(features))
      await admin.query(
        `INSERT INTO plan_version_features (plan_version_id, feature_key, enabled) VALUES ($1, $2, $3)`,
        [version, key, enabled],
      );
    await admin.query('UPDATE subscriptions SET plan_version_id = $1 WHERE tenant_id = $2', [
      version,
      tenantId,
    ]);
  });
}

/** A station as the back office sends it. */
export const newStation = (code = 'NEW') => ({
  name: `Station ${code}`,
  code,
  address: '1 Test Road',
  state: 'Lagos',
  lga: 'Ikeja',
});

export const addStation = (adminUrl: string, tenantId: string, name = `S ${randomUUID()}`) =>
  withClient(adminUrl, (admin) =>
    admin.query('INSERT INTO stations (tenant_id, name) VALUES ($1, $2)', [tenantId, name]),
  );
