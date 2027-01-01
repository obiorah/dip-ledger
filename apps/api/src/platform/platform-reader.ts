import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  billingBills,
  billingCoupons,
  billingInvoices,
  billingPayments,
  desc,
  eq,
  gt,
  platformAdminLog,
  plans,
  sql,
  sampleTenants,
  supportGrants,
  tenantOverrides,
  type ConsoleDatabase,
  type ConsoleTx,
  type SQL,
} from '@dip-ledger/db';
import {
  businessVerification,
  lagosDate,
  overrideText,
  subscriptionState,
  supportAccess,
  type SubscriptionStatus,
  type VerificationStatus,
} from '@dip-ledger/domain';
import type {
  ContactListQuery,
  PlatformContact,
  PlatformContactList,
  PlatformLicence,
  PlatformLogEntry,
  PlatformTenant,
  PlatformTenantDetail,
  PlatformTenantList,
  TenantListQuery,
} from '@dip-ledger/contracts';
import { overrideInForce } from '../auth/entitlement.service.js';
import { transferReference } from '../billing/billing.service.js';
import { invoiceNumber } from '../billing/invoice-pdf.js';
import { CONSOLE_DATABASE } from './console-database.js';

const PAGE_SIZE = 50;
/** A missed payment is still a paying business; one that is read-only, cancelled or suspended is neither. */
const PAYS = { trial: ['trialing'], paying: ['active', 'past_due'] };
const iso = (at: Date | null) => at?.toISOString() ?? null;
/** What raw SQL gives back for a timestamp. */
type Stamp = Date | string | null;
const date = (at: Stamp) => (at === null ? null : new Date(at));

interface TenantRow extends Record<string, unknown> {
  id: string;
  name: string;
  rc_number: string | null;
  planned_stations: number | null;
  created_at: Stamp;
  plan_key: string;
  plan: string;
  version: number;
  status: SubscriptionStatus;
  trial_ends_at: Stamp;
  current_period_ends_at: Stamp;
  suspended_at: Stamp;
  suspended_reason: string | null;
  billing_interval: string | null;
  paid_stations: number | null;
  cancel_at_period_end: boolean;
  stations: number;
  users: number;
  last_activity_at: Stamp;
  verifications: VerificationStatus[] | null;
  trials_before: number;
}

/**
 * ONB-02: the trials an owner of this business had before it, in businesses they own or owned. Shown, and nothing is
 * refused for it. TODO(PRD-GAP): may one owner have one trial only?
 */
const TRIALS_BEFORE = sql`(SELECT count(DISTINCT old.id)::int
  FROM role_assignments mine
  JOIN memberships me ON me.tenant_id = mine.tenant_id AND me.id = mine.membership_id
  JOIN memberships them ON them.user_id = me.user_id AND them.tenant_id <> t.id
  JOIN role_assignments theirs ON theirs.tenant_id = them.tenant_id AND theirs.membership_id = them.id
                              AND theirs.role = 'owner'
  JOIN tenants old ON old.id = them.tenant_id AND old.created_at < t.created_at
  JOIN subscriptions os ON os.tenant_id = old.id AND os.trial_ends_at IS NOT NULL
 WHERE mine.tenant_id = t.id AND mine.role = 'owner' AND mine.revoked_at IS NULL AND me.deactivated_at IS NULL)`;

/** The latest licence of a station says where its verification stands (ONB-06). */
const STATION_VERIFICATION = sql`coalesce((SELECT l.status FROM station_licences l
  WHERE l.tenant_id = st.tenant_id AND l.station_id = st.id ORDER BY l.uploaded_at DESC LIMIT 1), 'unverified')`;

const tenantRows = (where: SQL) => sql<TenantRow>`
  SELECT t.id, t.name, t.rc_number, t.planned_stations, t.created_at,
         p.key AS plan_key, p.name AS plan, v.version, s.status, s.trial_ends_at, s.current_period_ends_at,
         s.suspended_at, s.suspended_reason, s.billing_interval, s.paid_stations, s.cancel_at_period_end,
         (SELECT count(*)::int FROM stations st WHERE st.tenant_id = t.id AND st.archived_at IS NULL) AS stations,
         (SELECT count(*)::int FROM memberships m WHERE m.tenant_id = t.id AND m.deactivated_at IS NULL) AS users,
         (SELECT max(a.server_at) FROM audit_log a WHERE a.tenant_id = t.id) AS last_activity_at,
         (SELECT array_agg(${STATION_VERIFICATION}) FROM stations st
           WHERE st.tenant_id = t.id AND st.archived_at IS NULL) AS verifications,
         ${TRIALS_BEFORE} AS trials_before
    FROM tenants t
    JOIN subscriptions s ON s.tenant_id = t.id
    JOIN plan_versions v ON v.id = s.plan_version_id
    JOIN plans p ON p.id = v.plan_id
   WHERE ${where}
   ORDER BY t.created_at DESC, t.id`;

const tenantView = (row: TenantRow, now: Date): PlatformTenant => {
  const state = subscriptionState(
    {
      status: row.status,
      trialEndsAt: date(row.trial_ends_at),
      currentPeriodEndsAt: date(row.current_period_ends_at),
      suspendedAt: date(row.suspended_at),
    },
    now,
  );
  return {
    id: row.id,
    name: row.name,
    plan: row.plan,
    planVersion: row.version,
    status: state.suspended ? 'suspended' : state.status,
    stations: row.stations,
    users: row.users,
    createdAt: iso(date(row.created_at))!,
    lastActivityAt: iso(date(row.last_activity_at)),
    trialEndsAt: iso(date(row.trial_ends_at)),
    trialsBefore: row.trials_before,
    verification: businessVerification(row.verifications ?? []),
  };
};

/** ADM-02, ADM-03: what the console shows of the tenants. Everything here is read as app_console (ADR 0031). */
@Injectable()
export class PlatformReader {
  constructor(@Inject(CONSOLE_DATABASE) private readonly database: ConsoleDatabase | null) {}

  private tx<T>(fn: (tx: ConsoleTx) => Promise<T>): Promise<T> {
    return this.database!.tx(fn);
  }

  async tenants(query: TenantListQuery, now = new Date()): Promise<PlatformTenantList> {
    return this.tx(async (tx) => {
      const { rows } = await tx.execute<TenantRow>(tenantRows(sql`true`));
      // Status and verification are worked out by the domain's rules, so the filters run here and not in SQL.
      const found = rows
        .filter((row) => !query.plan || row.plan_key === query.plan)
        .map((row) => tenantView(row, now))
        .filter((tenant) => fits(tenant, query));
      const page = found.slice((query.page - 1) * PAGE_SIZE, query.page * PAGE_SIZE);
      return {
        tenants: page,
        total: found.length,
        page: query.page,
        pageSize: PAGE_SIZE,
        plans: await tx
          .select({ key: plans.key, name: plans.name })
          .from(plans)
          .orderBy(asc(plans.displayOrder)),
      };
    });
  }

  async tenant(id: string, now = new Date()): Promise<PlatformTenantDetail> {
    return this.tx(async (tx) => {
      const { rows } = await tx.execute<TenantRow>(tenantRows(sql`t.id = ${id}`));
      const row = rows[0];
      if (!row) throw noTenant();
      const tenant = tenantView(row, now);
      const usage = await tx.execute<{ shifts: number; sales: number; devices: number }>(sql`
        SELECT (SELECT count(*)::int FROM shifts WHERE tenant_id = ${id}) AS shifts,
               ((SELECT count(*) FROM fuel_sales WHERE tenant_id = ${id})
                 + (SELECT count(*) FROM mart_sales WHERE tenant_id = ${id}))::int AS sales,
               (SELECT count(*)::int FROM devices WHERE tenant_id = ${id} AND revoked_at IS NULL) AS devices`);
      const stationList = await tx.execute<{
        id: string;
        name: string;
        place: string;
        archived: boolean;
        verification: VerificationStatus;
      }>(sql`
        SELECT st.id, st.name, concat_ws(', ', st.address, st.lga, st.state) AS place,
               st.archived_at IS NOT NULL AS archived, ${STATION_VERIFICATION} AS verification
          FROM stations st WHERE st.tenant_id = ${id} ORDER BY st.created_at, st.id`);
      // Named columns only: the console's role may not read the others.
      const bills = await tx
        .select({
          id: billingBills.id,
          kind: billingBills.kind,
          lines: billingBills.lines,
          totalKobo: billingBills.totalKobo,
          dueAt: billingBills.dueAt,
          byTransfer: billingBills.byTransfer,
        })
        .from(billingBills)
        .where(and(eq(billingBills.tenantId, id), eq(billingBills.status, 'open')))
        .orderBy(asc(billingBills.dueAt));
      const invoices = await tx
        .select({
          id: billingInvoices.id,
          number: billingInvoices.number,
          lines: billingInvoices.lines,
          totalKobo: billingInvoices.totalKobo,
          paidAt: billingInvoices.paidAt,
        })
        .from(billingInvoices)
        .where(eq(billingInvoices.tenantId, id))
        .orderBy(desc(billingInvoices.number))
        .limit(100);
      const payments = await tx
        .select({
          id: billingPayments.id,
          amountKobo: billingPayments.amountKobo,
          method: billingPayments.method,
          status: billingPayments.status,
          failure: billingPayments.failure,
          surplus: billingPayments.surplus,
          startedAt: billingPayments.startedAt,
        })
        .from(billingPayments)
        .where(eq(billingPayments.tenantId, id))
        .orderBy(desc(billingPayments.startedAt))
        .limit(50);
      const [coupon] = await tx
        .select({ code: billingCoupons.code, monthsLeft: billingCoupons.monthsLeft })
        .from(billingCoupons)
        .where(and(eq(billingCoupons.tenantId, id), sql`${billingCoupons.monthsLeft} > 0`));
      const overrides = await tx
        .select({
          id: tenantOverrides.id,
          key: tenantOverrides.key,
          value: tenantOverrides.value,
          reason: tenantOverrides.reason,
          expiresAt: tenantOverrides.expiresAt,
          createdAt: tenantOverrides.createdAt,
        })
        .from(tenantOverrides)
        .where(and(eq(tenantOverrides.tenantId, id), overrideInForce(now)))
        .orderBy(asc(tenantOverrides.createdAt));
      const grants = await tx
        .select({
          access: supportGrants.access,
          expiresAt: supportGrants.expiresAt,
          endedAt: supportGrants.endedAt,
        })
        .from(supportGrants)
        .where(and(eq(supportGrants.tenantId, id), gt(supportGrants.expiresAt, now)));
      const support = supportAccess(grants, now);
      const [sample] = await tx
        .select({ since: sampleTenants.createdAt })
        .from(sampleTenants)
        .where(eq(sampleTenants.realTenantId, id));
      return {
        ...tenant,
        support: { read: iso(support.read), write: iso(support.write) },
        rcNumber: row.rc_number,
        plannedStations: row.planned_stations,
        suspended: row.suspended_at
          ? { at: iso(date(row.suspended_at))!, reason: row.suspended_reason ?? '' }
          : null,
        sampleSince: iso(sample?.since ?? null),
        interval: row.billing_interval,
        paidStations: row.paid_stations,
        periodEndsAt: iso(date(row.current_period_ends_at)),
        cancelAtPeriodEnd: row.cancel_at_period_end,
        contacts: await this.contactsWhere(tx, sql`r.tenant_id = ${id}`, new Map([[id, tenant]])),
        usage: usage.rows[0]!,
        stationList: stationList.rows,
        licences: await this.licencesWhere(tx, sql`l.tenant_id = ${id}`),
        bills: bills.map(({ lines, byTransfer, ...bill }) => ({
          ...bill,
          label: lines[0]?.label ?? '',
          totalKobo: String(bill.totalKobo),
          dueAt: bill.dueAt.toISOString(),
          transferReference: byTransfer ? transferReference(bill.id) : null,
        })),
        invoices: invoices.map(({ lines, ...invoice }) => ({
          id: invoice.id,
          number: invoiceNumber(invoice.number),
          label: lines[0]?.label ?? '',
          totalKobo: String(invoice.totalKobo),
          paidAt: invoice.paidAt.toISOString(),
        })),
        payments: payments.map((payment) => ({
          ...payment,
          amountKobo: String(payment.amountKobo),
          startedAt: payment.startedAt.toISOString(),
        })),
        coupon: coupon ?? null,
        overrides: overrides.map(({ key, value, ...override }) => ({
          ...override,
          text: overrideText({ key, value }),
          expiresAt: iso(override.expiresAt),
          createdAt: override.createdAt.toISOString(),
        })),
        log: await this.logWhere(tx, id),
      };
    });
  }

  async contacts(query: ContactListQuery): Promise<PlatformContactList> {
    const found = await this.contactsFor(query);
    return {
      contacts: found.slice((query.page - 1) * PAGE_SIZE, query.page * PAGE_SIZE),
      total: found.length,
      page: query.page,
      pageSize: PAGE_SIZE,
      plans: await this.tx((tx) =>
        tx
          .select({ key: plans.key, name: plans.name })
          .from(plans)
          .orderBy(asc(plans.displayOrder)),
      ),
    };
  }

  /** ADM-02: the owners and managers that fit, by business and then by name. */
  contactsFor(query: Omit<ContactListQuery, 'page'>, now = new Date()): Promise<PlatformContact[]> {
    return this.tx(async (tx) => {
      const { rows } = await tx.execute<TenantRow>(tenantRows(sql`true`));
      const tenants = new Map(
        rows
          .filter((row) => !query.plan || row.plan_key === query.plan)
          .map((row) => [row.id, tenantView(row, now)] as const),
      );
      const words = query.q?.toLowerCase();
      return (await this.contactsWhere(tx, sql`true`, tenants)).filter(
        (contact) =>
          (!words || `${contact.name} ${contact.tenantName}`.toLowerCase().includes(words)) &&
          (!query.role || contact.roles.includes(query.role)) &&
          (!query.pays || PAYS[query.pays].includes(contact.status)) &&
          (!query.offers || contact.offers === query.offers),
      );
    });
  }

  /** Who left the business, or is no owner or manager any more, is not among them. */
  private async contactsWhere(
    tx: ConsoleTx,
    where: SQL,
    tenants: ReadonlyMap<string, PlatformTenant>,
  ): Promise<PlatformContact[]> {
    const { rows } = await tx.execute<{
      tenant_id: string;
      user_id: string;
      name: string;
      email: string;
      phone: string | null;
      whatsapp: string | null;
      roles: PlatformContact['roles'];
      stations: string[];
      agreed: boolean | null;
      answered_at: Stamp;
    }>(sql`
      SELECT r.tenant_id, u.id AS user_id, u.name, u.email, u.phone, u.whatsapp, a.agreed, a.answered_at,
             array_agg(DISTINCT r.role) AS roles,
             coalesce(array_agg(DISTINCT st.name) FILTER (WHERE r.role = 'station_manager' AND st.id IS NOT NULL),
                      '{}') AS stations
        FROM role_assignments r
        JOIN memberships m ON m.tenant_id = r.tenant_id AND m.id = r.membership_id AND m.deactivated_at IS NULL
        JOIN users u ON u.id = m.user_id
        LEFT JOIN stations st ON st.tenant_id = r.tenant_id AND st.id = r.station_id
        LEFT JOIN LATERAL (SELECT x.agreed, x.answered_at FROM marketing_answers x
                            WHERE x.user_id = u.id ORDER BY x.seq DESC LIMIT 1) a ON true
       WHERE r.revoked_at IS NULL AND r.role IN ('owner', 'station_manager') AND ${where}
       GROUP BY r.tenant_id, u.id, u.name, u.email, u.phone, u.whatsapp, a.agreed, a.answered_at
       ORDER BY 'owner' = ANY (array_agg(r.role)) DESC, u.name, u.id`);
    return rows
      .flatMap((row) => {
        const tenant = tenants.get(row.tenant_id);
        if (!tenant) return [];
        return {
          tenantId: tenant.id,
          tenantName: tenant.name,
          plan: tenant.plan,
          status: tenant.status,
          userId: row.user_id,
          name: row.name,
          email: row.email.endsWith('.invalid') ? null : row.email,
          roles: row.roles,
          stations: row.stations,
          phone: row.phone,
          whatsapp: row.whatsapp,
          offers: row.agreed === null ? ('unanswered' as const) : row.agreed ? 'yes' : 'no',
          offersAt: iso(date(row.answered_at)),
        } satisfies PlatformContact;
      })
      .sort((a, b) => a.tenantName.localeCompare(b.tenantName));
  }

  /** ADM-04: the licences waiting for a decision, oldest first. */
  waitingLicences(): Promise<PlatformLicence[]> {
    return this.tx((tx) => this.licencesWhere(tx, sql`l.status = 'pending'`));
  }

  /** Where a licence's file is, and whose it is. */
  async licenceFile(id: string) {
    const { rows } = await this.tx((tx) =>
      tx.execute<{ tenant_id: string; object_path: string; content_type: string }>(
        sql`SELECT tenant_id, object_path, content_type FROM station_licences WHERE id = ${id}`,
      ),
    );
    if (!rows[0]) throw new NotFoundException({ code: 'LICENCE_NOT_FOUND' });
    const { tenant_id, object_path, content_type } = rows[0];
    return { tenantId: tenant_id, path: object_path, contentType: content_type };
  }

  log(): Promise<PlatformLogEntry[]> {
    return this.tx((tx) => this.logWhere(tx, null));
  }

  private async licencesWhere(tx: ConsoleTx, where: SQL): Promise<PlatformLicence[]> {
    const { rows } = await tx.execute<{
      id: string;
      tenant_id: string;
      tenant: string;
      station: string;
      place: string;
      licence_no: string | null;
      content_type: string;
      status: string;
      reason: string | null;
      uploaded_at: Stamp;
    }>(sql`
      SELECT l.id, l.tenant_id, t.name AS tenant, st.name AS station,
             concat_ws(', ', st.address, st.lga, st.state) AS place, st.nmdpra_licence_no AS licence_no,
             l.content_type, l.status, l.reason, l.uploaded_at
        FROM station_licences l
        JOIN tenants t ON t.id = l.tenant_id
        JOIN stations st ON st.tenant_id = l.tenant_id AND st.id = l.station_id
       WHERE ${where} ORDER BY l.uploaded_at LIMIT 200`);
    return rows.map((row) => ({
      id: row.id,
      tenantId: row.tenant_id,
      tenantName: row.tenant,
      stationName: row.station,
      stationAddress: row.place,
      licenceNo: row.licence_no,
      contentType: row.content_type,
      status: row.status,
      reason: row.reason,
      uploadedAt: iso(date(row.uploaded_at))!,
    }));
  }

  private async logWhere(tx: ConsoleTx, tenantId: string | null): Promise<PlatformLogEntry[]> {
    const rows = await tx
      .select()
      .from(platformAdminLog)
      .where(tenantId ? eq(platformAdminLog.tenantId, tenantId) : undefined)
      .orderBy(desc(platformAdminLog.seq))
      .limit(200);
    return rows.map((row) => ({
      seq: String(row.seq),
      at: row.at.toISOString(),
      admin: row.adminEmail,
      action: row.action,
      tenantId: row.tenantId,
      entityType: row.entityType,
      before: row.before,
      after: row.after,
      reason: row.reason,
    }));
  }
}

export const noTenant = () =>
  new NotFoundException({ code: 'TENANT_NOT_FOUND', message: 'There is no such business.' });

/** ADM-02: every filter given has to fit. A day counts whole, as in Lagos. */
function fits(tenant: PlatformTenant, query: TenantListQuery): boolean {
  const within = <T extends string | number>(
    value: T | null,
    from: T | undefined,
    to: T | undefined,
  ): boolean =>
    value === null
      ? from === undefined && to === undefined
      : (from === undefined || value >= from) && (to === undefined || value <= to);
  const dayOf = (at: string | null) => at && lagosDate(new Date(at));
  return (
    (!query.q || tenant.name.toLowerCase().includes(query.q.toLowerCase())) &&
    (!query.status || tenant.status === query.status) &&
    (!query.verification || tenant.verification === query.verification) &&
    within(tenant.stations, query.stationsMin, query.stationsMax) &&
    within(tenant.users, query.usersMin, query.usersMax) &&
    within(dayOf(tenant.createdAt), query.createdFrom, query.createdTo) &&
    within(dayOf(tenant.lastActivityAt), query.activeFrom, query.activeTo) &&
    within(dayOf(tenant.trialEndsAt), query.trialEndsFrom, query.trialEndsTo)
  );
}
