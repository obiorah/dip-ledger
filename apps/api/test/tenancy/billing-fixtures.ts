// PLT-01 cross-tenant suite for billing (BIL-02 to BIL-07, ADR 0030). What a bill or a try said never changes,
// only how it ended, so for the battery they are append-only like the invoices.
import { randomUUID } from 'node:crypto';
import type { TableFixture, TenantRefs } from './fixtures.js';

const sub = (refs: TenantRefs | undefined) => {
  if (!refs) throw new Error('This fixture needs the tenant refs from createRefs');
  return refs.subscriptionId;
};

/** After subscriptions. Each row takes the subscription's id as its own, for the next ones to point at. */
export const BILLING_FIXTURES: Record<string, TableFixture> = {
  billing_bills: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: sub(refs),
      tenant_id: tenantId,
      subscription_id: sub(refs),
      kind: 'subscribe',
      terms: '{}',
      lines: '[]',
      net_kobo: '4000000',
      vat_rate_bp: 750,
      vat_kobo: '300000',
      total_kobo: '4300000',
      due_at: '2026-12-19T10:00:00Z',
    }),
  },
  billing_authorizations: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId) => ({
      tenant_id: tenantId,
      mode: 'test',
      code_encrypted: 'v1.sealed',
      email: 'battery@example.com',
      channel: 'card',
    }),
  },
  billing_mandates: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      mode: 'test',
      reference: randomUUID(),
      bill_id: sub(refs),
      email: 'battery@example.com',
    }),
  },
  billing_payments: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: sub(refs),
      tenant_id: tenantId,
      bill_id: sub(refs),
      reference: randomUUID(),
      method: 'checkout',
      mode: 'test',
      amount_kobo: '4300000',
    }),
  },
  billing_invoices: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: sub(refs),
      tenant_id: tenantId,
      number: String(900_000_000 + Math.floor(Math.random() * 1_000_000)),
      bill_id: sub(refs),
      payment_id: sub(refs),
      seller: '{"name":"Test Platform"}',
      buyer: '{"name":"Battery"}',
      lines: '[]',
      net_kobo: '4000000',
      vat_rate_bp: 750,
      vat_kobo: '300000',
      total_kobo: '4300000',
      period_starts_at: '2026-12-19T10:00:00Z',
      period_ends_at: '2027-01-19T10:00:00Z',
      paid_at: '2026-12-19T10:00:00Z',
    }),
  },
  billing_coupons: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      coupon_id: refs!.couponId,
      code: 'BATTERY',
      kind: 'percent',
      percent_bp: 5000,
      months_left: 6,
    }),
  },
  billing_events: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId) => ({ tenant_id: tenantId, event_key: `charge.success:${randomUUID()}` }),
  },
  // ADR 0033: what a business was told is kept, only how it ended can be written.
  scheduled_plan_changes: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      rollout_seq: refs!.rollout.seq,
      from_version_id: refs!.rollout.versionId,
      to_version_id: refs!.rollout.versionId,
      status: 'kept',
    }),
  },
  // BR-SUB-08: the 30 days are counted from it, so it never changes.
  addon_change_notices: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      addon_version_id: refs!.addonVersionId,
      outcome: 'stays',
    }),
  },
  billing_notices: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      notice_key: `invoice:${randomUUID()}`,
      kind: 'invoice',
      invoice_id: sub(refs),
    }),
  },
  // ADR 0031: what was sent and given never changes, only how it ended.
  station_licences: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: refs!.stationId,
      object_path: 'licences/battery.pdf',
      content_type: 'application/pdf',
      size_bytes: '100',
      uploaded_by: refs!.userId,
    }),
  },
  support_grants: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      access: 'read',
      granted_by: refs!.userId,
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    }),
  },
  tenant_overrides: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId) => ({
      tenant_id: tenantId,
      kind: 'feature',
      key: 'mart.pos',
      reason: 'Battery',
      created_by: randomUUID(),
    }),
  },
};
