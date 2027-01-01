'use client';

import { useState, type ReactNode } from 'react';
import {
  FEATURE_KEYS,
  FEATURE_NAMES,
  formatNaira,
  isPerStationLimit,
  limitAmount,
  LIMIT_KEYS,
  LIMIT_NAMES,
  parseNaira,
} from '@dip-ledger/domain';
import type {
  PlanVersionInput,
  PlatformPlan,
  PlatformPlans,
  RolloutPreview,
} from '@dip-ledger/contracts';
import { api } from '../lib/api';
import { limitText, NO_TERMS, termsFrom } from '../lib/plans';
import { basisPoints, dayText, lastDayText, naira, percent } from '../lib/text';
import { ActionForm, Card, Chip, Field, Problem, Reason, Table, useLoad } from './ui';

type Version = PlatformPlan['versions'][number];

export const STATUS = {
  draft: { name: 'Draft', look: 'wait' },
  active: { name: 'Offered', look: 'closed' },
  retired: { name: 'Retired', look: '' },
} as const;
const LOGGED = 'It is kept in the admin log.';

/** ADM-05, ADM-10, BIL-01, BIL-09: plans, their versions, moves and coupons. */
export function Plans() {
  const { data, error, reload } = useLoad(api.plans);
  return (
    <>
      <h1>Plans</h1>
      {error ? <Problem>{error}</Problem> : null}
      {data ? <PlansView data={data} onChange={reload} /> : null}
    </>
  );
}

export function PlansView({ data, onChange }: { data: PlatformPlans; onChange: () => void }) {
  const { plans, changes, coupons } = data;
  const ids = plans.map((plan) => plan.id);
  const swap = (index: number) => {
    const next = [...ids];
    [next[index - 1], next[index]] = [next[index]!, next[index - 1]!];
    return api.orderPlans(next);
  };
  return (
    <>
      {plans.map((plan, index) => (
        <PlanCard
          // A new version starts the forms again from its terms.
          key={`${plan.id}:${plan.versions[0]!.version}`}
          plan={plan}
          onEarlier={index === 0 ? null : () => swap(index)}
          onChange={onChange}
        />
      ))}
      <div className="columns">
        <Card title="Add a plan">
          <p className="muted">It starts as a draft. Nobody sees it until you offer it.</p>
          <ActionForm
            button="Add the plan"
            done="Added as a draft."
            send={(fields) => api.addPlan({ name: fields.name!, terms: termsFrom(fields) })}
            onDone={onChange}
          >
            <Field label="Name">
              <input className="field" name="name" required minLength={2} maxLength={60} />
            </Field>
            <TermsFields terms={NO_TERMS} />
          </ActionForm>
        </Card>
        <MoveCard plans={plans} onChange={onChange} />
      </div>
      <Card title="Changes so far">
        <Table
          caption="New versions and moves"
          empty="No plan has changed yet."
          rows={changes}
          rowKey={(row) => row.seq}
          columns={[
            { label: 'Day', cell: (row) => dayText(row.createdAt) },
            {
              label: 'Change',
              cell: (row) => (row.from ? `Move from ${row.from} to ${row.to}` : `New: ${row.to}`),
            },
            {
              label: 'What takes away',
              cell: (row) =>
                row.mode === 'grandfather'
                  ? 'Never reaches businesses on older versions'
                  : 'At the first renewal 30 days after notice',
            },
            { label: 'Waiting', cell: (row) => row.waiting, figure: true },
            { label: 'On it', cell: (row) => row.applied, figure: true },
            { label: 'Reason', cell: (row) => row.reason },
          ]}
        />
      </Card>
      <Coupons coupons={coupons} onChange={onChange} />
    </>
  );
}

function PlanCard({
  plan,
  onEarlier,
  onChange,
}: {
  plan: PlatformPlan;
  onEarlier: (() => Promise<unknown>) | null;
  onChange: () => void;
}) {
  const latest = plan.versions[0]!;
  const { name, look } = STATUS[plan.status];
  return (
    <Card title={plan.name}>
      <div className="row">
        <Chip name={name} look={look} />
        {onEarlier ? (
          <ActionForm button="Move up" look="alt" send={onEarlier} onDone={onChange} />
        ) : null}
      </div>
      <Table
        caption={`Versions of ${plan.name}`}
        empty=""
        rows={plan.versions}
        rowKey={(row) => row.id}
        columns={[
          { label: 'Version', cell: (row) => row.version, figure: true },
          { label: 'Since', cell: (row) => dayText(row.createdAt) },
          {
            label: 'A station a month',
            cell: (row) => naira(row.pricePerStationKobo),
            figure: true,
          },
          { label: 'Gives', cell: (row) => <Gives version={row} /> },
          { label: 'Paying', cell: (row) => row.paying, figure: true },
          { label: 'Not paying', cell: (row) => row.others, figure: true },
        ]}
      />
      <details>
        <summary>Make a new version</summary>
        <WithPreview<Omit<PlanVersionInput, 'reason'>>
          button={`Publish version ${latest.version + 1}`}
          done={onChange}
          read={(fields) => ({
            basedOn: latest.version,
            terms: termsFrom(fields),
            mode: fields.mode as 'renewal' | 'grandfather',
          })}
          preview={(input) => api.previewVersion(plan.id, input)}
          send={(input, reason) => api.publishVersion(plan.id, { ...input, reason })}
        >
          <TermsFields terms={latest} />
          <ModeField />
        </WithPreview>
      </details>
      <details>
        <summary>{plan.status === 'active' ? 'Rename or retire' : 'Rename or offer'}</summary>
        <ActionForm
          button="Save the name"
          done="Saved."
          send={({ name: next }) => api.updatePlan(plan.id, { name: next! })}
          onDone={onChange}
        >
          <Field label="Name">
            <input
              className="field"
              name="name"
              defaultValue={plan.name}
              required
              minLength={2}
              maxLength={60}
            />
          </Field>
        </ActionForm>
        {plan.status === 'active' ? (
          <ActionForm
            button="Retire this plan"
            danger
            send={() => api.updatePlan(plan.id, { status: 'retired' })}
            onDone={onChange}
          >
            <p className="muted">
              Nobody can choose it any more. Businesses on it stay, and go on renewing.
            </p>
          </ActionForm>
        ) : (
          <ActionForm
            button="Offer this plan"
            send={() => api.updatePlan(plan.id, { status: 'active' })}
            onDone={onChange}
          >
            <p className="muted">Every business can choose it from then on.</p>
          </ActionForm>
        )}
      </details>
    </Card>
  );
}

/** BR-SUB-08. */
export const ModeField = () => (
  <fieldset className="choices">
    <legend>If businesses lose something or pay more</legend>
    <label>
      <input type="radio" name="mode" value="renewal" defaultChecked /> It applies at their first
      renewal 30 days after we tell them
    </label>
    <label>
      <input type="radio" name="mode" value="grandfather" /> They keep the version they have
    </label>
  </fieldset>
);

const limitValue = (value: string | null | undefined) =>
  value === null ? null : BigInt(value ?? '0');
const Gives = ({ version }: { version: Version }) => (
  <>
    {FEATURE_KEYS.filter((key) => version.features[key])
      .map((key) => FEATURE_NAMES[key])
      .join(', ') || 'No features'}
    <br />
    <small className="muted">
      {LIMIT_KEYS.map(
        (key) => `${LIMIT_NAMES[key]}: ${limitAmount(key, limitValue(version.limits[key]))}`,
      ).join(' · ')}
    </small>
  </>
);

/** BIL-12: a price, features and limits. */
function TermsFields({
  terms,
}: {
  terms: Pick<Version, 'pricePerStationKobo' | 'features' | 'limits'>;
}) {
  return (
    <>
      <Field label="Price for a station a month" hint="In naira, without VAT.">
        <input
          className="field num"
          name="price"
          inputMode="decimal"
          defaultValue={formatNaira(BigInt(terms.pricePerStationKobo))}
          required
        />
      </Field>
      <fieldset className="choices">
        <legend>Features</legend>
        {FEATURE_KEYS.map((key) => (
          <label key={key}>
            <input type="checkbox" name={`feature:${key}`} defaultChecked={!!terms.features[key]} />{' '}
            {FEATURE_NAMES[key]}
          </label>
        ))}
      </fieldset>
      <div className="fields">
        {LIMIT_KEYS.map((key) => (
          <Field
            key={key}
            label={LIMIT_NAMES[key]}
            hint={`${key === 'ai_monthly_cap_kobo' ? 'Naira' : key === 'storage_gb' ? 'GB' : 'Number'}${
              isPerStationLimit(key) ? ' for each station' : ''
            }, or unlimited.`}
          >
            <input
              className="field num"
              name={`limit:${key}`}
              defaultValue={limitText(key, terms.limits[key])}
              required
            />
          </Field>
        ))}
      </div>
    </>
  );
}

/** ADM-05: who is affected is shown before anything can be saved, and again after each change of the form. */
export function WithPreview<T>({
  button,
  read,
  preview,
  send,
  done,
  children,
}: {
  button: string;
  read: (fields: Record<string, string>) => T;
  preview: (input: T) => Promise<RolloutPreview>;
  send: (input: T, reason: string) => Promise<unknown>;
  done: () => void;
  children: ReactNode;
}) {
  const [seen, setSeen] = useState<{ input: T; result: RolloutPreview } | null>(null);
  return (
    <>
      <div onChange={() => setSeen(null)}>
        <ActionForm
          button="See who it reaches"
          keep
          send={async (fields) => {
            const input = read(fields);
            setSeen({ input, result: await preview(input) });
          }}
        >
          {children}
        </ActionForm>
      </div>
      {seen ? (
        <>
          <Preview result={seen.result} />
          <ActionForm
            button={button}
            send={({ reason }) => send(seen.input, reason!)}
            onDone={() => {
              setSeen(null);
              done();
            }}
          >
            <Reason hint={LOGGED} />
          </ActionForm>
        </>
      ) : null}
    </>
  );
}

const List = ({ title, items }: { title: string; items: string[] }) =>
  items.length === 0 ? null : (
    <>
      <p>
        <strong>{title}</strong>
      </p>
      <ul>
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </>
  );

export function Preview({ result }: { result: RolloutPreview }) {
  const { gains, losses, now, renewal, stays, businesses } = result;
  return (
    <div role="status">
      <h3>Who it reaches</h3>
      <List title="Better for businesses" items={gains} />
      <List title="Worse for businesses" items={losses} />
      <p>
        {now} within a minute, {renewal} at a renewal after 30 days’ notice, {stays} not at all.
      </p>
      <details open={businesses.length <= 10}>
        <summary>Each business</summary>
        <Table
          caption="Businesses on an older version"
          empty="No business is on it now."
          rows={businesses}
          rowKey={(row) => row.tenantId}
          columns={[
            { label: 'Business', cell: (row) => row.name },
            { label: 'On now', cell: (row) => `${row.plan} v${row.version}` },
            {
              label: 'When',
              cell: (row) =>
                ({
                  now: 'Within a minute',
                  renewal: `At the renewal on ${dayText(row.at)}`,
                  stays: 'Stays as it is',
                })[row.outcome],
            },
            { label: 'Gets', cell: (row) => row.gains.join(', ') || '–' },
            { label: 'Loses', cell: (row) => row.losses.join(', ') || '–' },
          ]}
        />
      </details>
    </div>
  );
}

/** ADM-10, BR-SUB-10. */
function MoveCard({ plans, onChange }: { plans: PlatformPlan[]; onChange: () => void }) {
  const options = (list: PlatformPlan[]) =>
    list.flatMap((plan) =>
      plan.versions.map((version) => (
        <option key={version.id} value={version.id}>
          {plan.name} v{version.version} ({version.paying} paying)
        </option>
      )),
    );
  return (
    <Card title="Move businesses">
      <p className="muted">
        Every business that pays for one version goes to another, at its first renewal 30 days after
        we tell the owner. A plan that is still offered must be retired first.
      </p>
      <WithPreview
        button="Move them"
        done={onChange}
        read={(fields) => ({ fromVersionId: fields.from!, toVersionId: fields.to! })}
        preview={api.previewMove}
        send={(move, reason) => api.movePlan({ ...move, reason })}
      >
        <Field label="From">
          <select className="field" name="from" required defaultValue="">
            <option value="" disabled>
              Choose
            </option>
            {options(plans)}
          </select>
        </Field>
        <Field label="To">
          <select className="field" name="to" required defaultValue="">
            <option value="" disabled>
              Choose
            </option>
            {options(plans.filter((plan) => plan.status !== 'draft'))}
          </select>
        </Field>
      </WithPreview>
    </Card>
  );
}

export function termsOfCoupon(fields: Record<string, string>): PlanlessCoupon {
  const value = fields.value ?? '';
  if (fields.kind === 'percent') {
    const percentBp = basisPoints(value);
    if (!percentBp) throw new Error('Enter a percentage, like 50.');
    return { percentBp };
  }
  const amount = parseNaira(value);
  if (!amount) throw new Error('Enter an amount in naira, like 5,000.');
  return { amountKobo: String(amount) };
}
type PlanlessCoupon = { percentBp: number } | { amountKobo: string };

function Coupons({
  coupons,
  onChange,
}: {
  coupons: PlatformPlans['coupons'];
  onChange: () => void;
}) {
  return (
    <Card title="Coupons">
      <Table
        caption="Coupons"
        empty="No coupon yet."
        rows={coupons}
        rowKey={(row) => row.id}
        columns={[
          { label: 'Code', cell: (row) => row.code },
          {
            label: 'Takes off',
            cell: (row) =>
              row.kind === 'percent'
                ? percent(row.percentBp ?? 0)
                : `${naira(row.amountKobo ?? '0')} a month`,
          },
          { label: 'Months', cell: (row) => row.months, figure: true },
          {
            label: 'Taken',
            cell: (row) => `${row.redemptions} of ${row.maxRedemptions ?? 'any number'}`,
          },
          { label: 'Last day', cell: (row) => lastDayText(row.endsAt) },
          {
            label: 'Now',
            cell: (row) =>
              row.active ? (
                <ActionForm
                  button="End it"
                  look="alt"
                  send={() => api.endCoupon(row.id)}
                  onDone={onChange}
                />
              ) : (
                'Ended'
              ),
          },
        ]}
      />
      <details>
        <summary>Add a coupon</summary>
        <ActionForm
          button="Add the coupon"
          done="Added."
          send={(fields) =>
            api.addCoupon({
              code: fields.code!,
              ...termsOfCoupon(fields),
              months: Number(fields.months),
              maxRedemptions: fields.max ? Number(fields.max) : null,
              ...(fields.lastDay ? { lastDay: fields.lastDay } : {}),
            })
          }
          onDone={onChange}
        >
          <div className="fields">
            <Field label="Code" hint="Letters, digits and dashes.">
              <input className="field" name="code" required maxLength={40} autoComplete="off" />
            </Field>
            <Field label="Kind">
              <select className="field" name="kind" defaultValue="percent">
                <option value="percent">Percentage</option>
                <option value="fixed">Naira a month</option>
              </select>
            </Field>
            <Field label="How much">
              <input className="field num" name="value" inputMode="decimal" required />
            </Field>
            <Field label="For how many months">
              <input
                className="field num"
                name="months"
                type="number"
                min={1}
                max={60}
                defaultValue={1}
                required
              />
            </Field>
            <Field label="How many businesses may take it" hint="Empty: any number.">
              <input className="field num" name="max" type="number" min={1} />
            </Field>
            <Field label="Last day to take it" hint="Empty: no end.">
              <input className="field" name="lastDay" type="date" />
            </Field>
          </div>
        </ActionForm>
      </details>
    </Card>
  );
}
