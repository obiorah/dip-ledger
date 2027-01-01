'use client';

import Link from 'next/link';
import { useCallback, useState } from 'react';
import type { PlatformTenantDetail } from '@dip-ledger/contracts';
import {
  FEATURE_KEYS,
  FEATURE_NAMES,
  isFeatureKey,
  LIMIT_KEYS,
  LIMIT_NAMES,
  parseNaira,
} from '@dip-ledger/domain';
import { api } from '../lib/api';
import {
  dayText,
  lastDayText,
  naira,
  statusOf,
  timeText,
  trialsBefore,
  verificationOf,
} from '../lib/text';
import { ContactTable } from './contacts';
import { OpenLicence } from './licences';
import { LogTable } from './log';
import { ActionForm, Card, Chip, Facts, Field, Problem, Reason, Table, useLoad } from './ui';

/** ADM-03, ADM-04, ADM-11: one business. */
export function Tenant({ id }: { id: string }) {
  const load = useCallback(() => api.tenant(id), [id]);
  const { data, error, reload } = useLoad(load);
  if (error) return <Problem>{error}</Problem>;
  if (!data) return <p className="muted">Loading…</p>;
  return <TenantView tenant={data} onChange={reload} />;
}

const INTERVALS: Record<string, string> = {
  monthly: 'Every month',
  quarterly: 'Every 3 months',
  annual: 'Every year',
};
const PAYMENTS: Record<string, string> = {
  started: 'Started',
  processing: 'Under way',
  paid: 'Paid',
  failed: 'Failed',
  abandoned: 'Not finished',
};
const today = () => new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);

export function TenantView({
  tenant,
  onChange,
}: {
  tenant: PlatformTenantDetail;
  onChange: () => void;
}) {
  const { id } = tenant;
  const transfers = tenant.bills.filter((bill) => bill.transferReference);
  return (
    <>
      <p>
        <Link href="/">All businesses</Link>
      </p>
      <h1>
        {tenant.name} <Chip {...statusOf(tenant.status)} />
      </h1>
      {tenant.suspended ? (
        <Problem>
          Suspended since {timeText(tenant.suspended.at)}: {tenant.suspended.reason}
        </Problem>
      ) : null}
      {tenant.status === 'trialing' && tenant.trialsBefore > 0 ? (
        <p>
          <Chip look="wait" name={trialsBefore(tenant.trialsBefore)} />
        </p>
      ) : null}
      <div className="columns">
        <Card title="Business">
          <Facts
            items={[
              ['RC number', tenant.rcNumber ?? 'Not given'],
              ['Created', dayText(tenant.createdAt)],
              ['Last activity', dayText(tenant.lastActivityAt)],
              ...(tenant.sampleSince
                ? [['Sample data', `since ${dayText(tenant.sampleSince)}`] as const]
                : []),
              ['Verification', <Chip key="v" {...verificationOf(tenant.verification)} />],
            ]}
          />
        </Card>
        <Card title="Plan and use">
          <Facts
            items={[
              ['Plan', `${tenant.plan} v${tenant.planVersion}`],
              [
                'Pays',
                tenant.interval ? (INTERVALS[tenant.interval] ?? tenant.interval) : 'Nothing yet',
              ],
              tenant.interval
                ? [
                    tenant.cancelAtPeriodEnd ? 'Ends after' : 'Paid until',
                    lastDayText(tenant.periodEndsAt),
                  ]
                : ['Trial until', lastDayText(tenant.trialEndsAt)],
              ['Coupon', couponText(tenant)],
              ['Stations', `${tenant.stations}${planned(tenant)}`],
              ['Users', tenant.users],
              ['Devices', tenant.usage.devices],
              ['Shifts recorded', tenant.usage.shifts],
              ['Sales recorded', tenant.usage.sales],
            ]}
          />
        </Card>
      </div>

      <Card title="Owner and managers">
        <ContactTable contacts={tenant.contacts} />
      </Card>

      <Card title="Support access">
        {tenant.support.read ? (
          <>
            <p>
              The owner lets you look at the back office until {timeText(tenant.support.read)}
              {tenant.support.write
                ? `, and change station setup until ${timeText(tenant.support.write)}`
                : '. You can change nothing'}
              . They see each page you open.
            </p>
            <ActionForm
              button="Open the back office"
              send={async () => {
                const { url } = await api.openBackOffice(id);
                window.location.assign(url);
              }}
              onDone={() => undefined}
            >
              {null}
            </ActionForm>
          </>
        ) : (
          <p>Closed. The owner opens it under Settings, for 1, 4 or 24 hours.</p>
        )}
      </Card>

      <Card title="Stations and licences">
        <Table
          caption="Stations"
          empty="No station yet."
          rows={tenant.stationList}
          rowKey={(row) => row.id}
          columns={[
            { label: 'Station', cell: (row) => `${row.name}${row.archived ? ' (archived)' : ''}` },
            { label: 'Place', cell: (row) => row.place || '–' },
            {
              label: 'Verification',
              cell: (row) => <Chip {...verificationOf(row.verification)} />,
            },
          ]}
        />
        <Table
          caption="Licence files"
          empty="No licence has been sent."
          rows={tenant.licences}
          rowKey={(row) => row.id}
          columns={[
            { label: 'Licence of', cell: (row) => row.stationName },
            { label: 'Sent', cell: (row) => timeText(row.uploadedAt) },
            {
              label: 'Outcome',
              cell: (row) => (
                <>
                  <Chip {...verificationOf(row.status as 'pending')} /> {row.reason}
                </>
              ),
            },
            { label: 'File', cell: (row) => <OpenLicence id={row.id} /> },
          ]}
        />
      </Card>

      <Card title="Billing">
        {transfers.map((bill) => (
          <div key={bill.id} className="inset">
            <p>
              Waiting for a bank transfer of{' '}
              <strong className="num">{naira(bill.totalKobo)}</strong> with the reference{' '}
              <strong className="num">{bill.transferReference}</strong> ({bill.label}).
            </p>
            <ActionForm
              button="Note as received"
              send={({ amount, bankReference }) => {
                const kobo = parseNaira(amount!);
                if (kobo === null) throw new Error('Enter the amount in naira.');
                return api.transferReceived(id, bill.id, {
                  amountKobo: String(kobo),
                  bankReference: bankReference!,
                });
              }}
              onDone={onChange}
            >
              <Field label="Amount on the account (₦)">
                <input className="field num" name="amount" inputMode="decimal" required />
              </Field>
              <Field label="The bank’s reference">
                <input
                  className="field"
                  name="bankReference"
                  required
                  minLength={3}
                  maxLength={100}
                />
              </Field>
            </ActionForm>
          </div>
        ))}
        <h3>Invoices</h3>
        <Table
          caption="Invoices"
          empty="No invoice yet."
          rows={tenant.invoices}
          rowKey={(row) => row.id}
          columns={[
            { label: 'Number', cell: (row) => <span className="num">{row.number}</span> },
            { label: 'For', cell: (row) => row.label },
            { label: 'Paid', cell: (row) => dayText(row.paidAt) },
            { label: 'Amount', figure: true, cell: (row) => naira(row.totalKobo) },
          ]}
        />
        <h3>Payments tried</h3>
        <Table
          caption="Payments"
          empty="No payment yet."
          rows={tenant.payments}
          rowKey={(row) => row.id}
          columns={[
            { label: 'When', cell: (row) => timeText(row.startedAt) },
            { label: 'By', cell: (row) => row.method.replaceAll('_', ' ') },
            {
              label: 'Outcome',
              cell: (row) =>
                [
                  PAYMENTS[row.status] ?? row.status,
                  row.surplus ? 'Nothing was open to pay: refund it' : '',
                  row.failure ?? '',
                ]
                  .filter(Boolean)
                  .join('. '),
            },
            { label: 'Amount', figure: true, cell: (row) => naira(row.amountKobo) },
          ]}
        />
      </Card>

      <Overrides tenant={tenant} onChange={onChange} />

      <div className="columns">
        {tenant.interval ? null : (
          <Card title="Extend the trial">
            <ActionForm
              button="Extend"
              done="The trial is extended."
              send={({ lastDay, reason }) =>
                api.extendTrial(id, { lastDay: lastDay!, reason: reason! })
              }
              onDone={onChange}
            >
              <Field label="Last day">
                <input className="field" type="date" name="lastDay" min={today()} required />
              </Field>
              <Reason />
            </ActionForm>
          </Card>
        )}
        <Card title="Apply a coupon">
          <ActionForm
            button="Apply"
            done="The coupon counts from the next payment."
            send={({ code, reason }) => api.applyCoupon(id, { code: code!, reason: reason! })}
            onDone={onChange}
          >
            <Field label="Code">
              <input className="field num" name="code" autoComplete="off" required />
            </Field>
            <Reason hint="Kept in the admin log." />
          </ActionForm>
        </Card>
        <Card title={tenant.suspended ? 'End the suspension' : 'Suspend'}>
          <p>
            {tenant.suspended
              ? 'Everything works again at once, and the owners get an email.'
              : 'The business becomes read-only at once and is not charged. The owners get an email with the reason.'}
          </p>
          <ActionForm
            button={tenant.suspended ? 'End the suspension' : 'Suspend'}
            danger={!tenant.suspended}
            send={({ reason }) =>
              api.setSuspended(id, { suspended: !tenant.suspended, reason: reason! })
            }
            onDone={onChange}
          >
            <Reason hint="The owners read it in the email." />
          </ActionForm>
        </Card>
      </div>

      <Card title="What admins did here">
        <LogTable entries={tenant.log} />
      </Card>
    </>
  );
}

const couponText = ({ coupon }: PlatformTenantDetail) =>
  coupon
    ? `${coupon.code}, ${coupon.monthsLeft} ${coupon.monthsLeft === 1 ? 'month' : 'months'} left`
    : 'None';
const planned = ({ plannedStations, stations }: PlatformTenantDetail) =>
  plannedStations && plannedStations !== stations ? ` (said ${plannedStations} at sign-up)` : '';

/** ADM-11. */
function Overrides({ tenant, onChange }: { tenant: PlatformTenantDetail; onChange: () => void }) {
  const [key, setKey] = useState<string>('users');
  const [unlimited, setUnlimited] = useState(false);
  const isLimit = !isFeatureKey(key);
  const inNaira = key === 'ai_monthly_cap_kobo';
  return (
    <Card title="Overrides">
      <p className="muted">Extra features or limits on top of the plan. The owner sees them.</p>
      <Table
        caption="Overrides"
        empty="None."
        rows={tenant.overrides}
        rowKey={(row) => row.id}
        columns={[
          { label: 'Gives', cell: (row) => row.text },
          { label: 'Last day', cell: (row) => lastDayText(row.expiresAt) },
          { label: 'Reason', cell: (row) => row.reason },
          {
            label: 'End it now',
            cell: (row) => (
              <ActionForm
                button="End"
                danger
                send={({ reason }) => api.endOverride(tenant.id, row.id, reason!)}
                onDone={onChange}
              >
                <input
                  className="field"
                  name="reason"
                  aria-label="Reason to end it"
                  placeholder="Reason"
                  required
                  minLength={3}
                />
              </ActionForm>
            ),
          },
        ]}
      />
      <h3>Add one</h3>
      <ActionForm
        button="Add"
        done="Added. It counts at once."
        send={({ value, lastDay, reason }) => {
          const kobo = inNaira && !unlimited ? parseNaira(value ?? '') : null;
          if (inNaira && !unlimited && kobo === null) throw new Error('Enter the amount in naira.');
          return api.addOverride(tenant.id, {
            key,
            ...(isLimit ? { value: unlimited ? null : inNaira ? String(kobo) : value! } : {}),
            ...(lastDay ? { lastDay } : {}),
            reason: reason!,
          });
        }}
        onDone={onChange}
      >
        <Field label="What">
          <select className="field" value={key} onChange={(event) => setKey(event.target.value)}>
            <optgroup label="Limits">
              {LIMIT_KEYS.map((each) => (
                <option key={each} value={each}>
                  {LIMIT_NAMES[each]}
                </option>
              ))}
            </optgroup>
            <optgroup label="Features">
              {FEATURE_KEYS.map((each) => (
                <option key={each} value={each}>
                  {FEATURE_NAMES[each]}
                </option>
              ))}
            </optgroup>
          </select>
        </Field>
        {isLimit ? (
          <>
            <Field
              label={inNaira ? 'New limit (₦)' : 'New limit'}
              hint={
                key === 'stations'
                  ? undefined
                  : 'Counted as the plan counts it: most are per station.'
              }
            >
              <input
                className="field num"
                name="value"
                inputMode="numeric"
                required={!unlimited}
                disabled={unlimited}
              />
            </Field>
            <label className="tick">
              <input
                type="checkbox"
                checked={unlimited}
                onChange={(event) => setUnlimited(event.target.checked)}
              />{' '}
              Unlimited
            </label>
          </>
        ) : null}
        <Field
          label="Last day"
          hint="Empty: until somebody ends it. The owner is told 14 days before."
        >
          <input className="field" type="date" name="lastDay" min={today()} />
        </Field>
        <Reason hint="The owner sees it on the billing page." />
      </ActionForm>
    </Card>
  );
}
