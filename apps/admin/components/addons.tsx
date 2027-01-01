'use client';

import {
  FEATURE_KEYS,
  FEATURE_NAMES,
  formatNaira,
  isPerStationLimit,
  LIMIT_KEYS,
  LIMIT_NAMES,
  limitAmount,
  parseNaira,
  type LimitKey,
} from '@dip-ledger/domain';
import type {
  AddonTermsInput,
  AddonVersionInput,
  AiCapInput,
  PlatformAddon,
  PlatformAddons,
} from '@dip-ledger/contracts';
import { api } from '../lib/api';
import { addonTermsFrom, limitText } from '../lib/plans';
import { dayText, naira } from '../lib/text';
import { ModeField, STATUS, WithPreview } from './plans';
import { ActionForm, Card, Chip, Field, Problem, Table, useLoad } from './ui';

type Plans = PlatformAddons['plans'];
type OnPlan = AddonTermsInput['plans'][number];

/** BIL-13, ADM-05, ADM-12: add-ons, their versions, and the AI cap they can follow. */
export function Addons() {
  const { data, error, reload } = useLoad(api.addons);
  return (
    <>
      <h1>Add-ons</h1>
      {error ? <Problem>{error}</Problem> : null}
      {data ? <AddonsView data={data} onChange={reload} /> : null}
    </>
  );
}

export function AddonsView({ data, onChange }: { data: PlatformAddons; onChange: () => void }) {
  const { addons, plans, aiCaps } = data;
  const swap = (index: number) => {
    const ids = addons.map((addon) => addon.id);
    [ids[index - 1], ids[index]] = [ids[index]!, ids[index - 1]!];
    return api.orderAddons(ids);
  };
  return (
    <>
      {addons.map((addon, index) => (
        <AddonCard
          // A new version starts the forms again from its terms.
          key={`${addon.id}:${addon.versions[0]!.version}`}
          addon={addon}
          plans={plans}
          onEarlier={index === 0 ? null : () => swap(index)}
          onChange={onChange}
        />
      ))}
      <Card title="Add an add-on">
        <p className="muted">It starts as a draft. Nobody sees it until you offer it.</p>
        <ActionForm
          button="Add the add-on"
          done="Added as a draft."
          send={(fields) =>
            api.addAddon({ name: fields.name!, terms: addonTermsFrom(fields, plans) })
          }
          onDone={onChange}
        >
          <NameField />
          <TermsFields plans={plans} />
        </ActionForm>
      </Card>
      <AiCap caps={aiCaps} onChange={onChange} />
    </>
  );
}

const NameField = ({ name }: { name?: string }) => (
  <Field label="Name">
    <input
      className="field"
      name="name"
      defaultValue={name}
      required
      minLength={2}
      maxLength={60}
    />
  </Field>
);

function AddonCard({
  addon,
  plans,
  onEarlier,
  onChange,
}: {
  addon: PlatformAddon;
  plans: Plans;
  onEarlier: (() => Promise<unknown>) | null;
  onChange: () => void;
}) {
  const latest = addon.versions[0]!;
  const { name, look } = STATUS[addon.status];
  return (
    <Card title={addon.name}>
      <div className="row">
        <Chip name={name} look={look} />
        {onEarlier ? (
          <ActionForm button="Move up" look="alt" send={onEarlier} onDone={onChange} />
        ) : null}
      </div>
      <Table
        caption={`Versions of ${addon.name}`}
        empty=""
        rows={addon.versions}
        rowKey={(row) => row.id}
        columns={[
          { label: 'Version', cell: (row) => row.version, figure: true },
          { label: 'Since', cell: (row) => dayText(row.createdAt) },
          {
            label: 'A station a month',
            cell: (row) => naira(row.terms.pricePerStationKobo),
            figure: true,
          },
          {
            label: 'Goes on',
            cell: (row) => (
              <>
                {plans.flatMap((plan) => {
                  const on = row.terms.plans.find((each) => each.planId === plan.id);
                  return on ? [<Gives key={plan.id} name={plan.name} on={on} />] : [];
                })}
              </>
            ),
          },
          { label: 'Businesses', cell: (row) => row.subscribers, figure: true },
        ]}
      />
      <details>
        <summary>Make a new version</summary>
        <WithPreview<Omit<AddonVersionInput, 'reason'>>
          button={`Publish version ${latest.version + 1}`}
          done={onChange}
          read={(fields) => ({
            basedOn: latest.version,
            terms: addonTermsFrom(fields, plans),
            mode: fields.mode as 'renewal' | 'grandfather',
          })}
          preview={(input) => api.previewAddon(addon.id, input)}
          send={(input, reason) => api.publishAddon(addon.id, { ...input, reason })}
        >
          <TermsFields plans={plans} terms={latest.terms} />
          <ModeField />
        </WithPreview>
      </details>
      <details>
        <summary>{addon.status === 'active' ? 'Rename or retire' : 'Rename or offer'}</summary>
        <ActionForm
          button="Save the name"
          done="Saved."
          send={({ name: next }) => api.updateAddon(addon.id, { name: next! })}
          onDone={onChange}
        >
          <NameField name={addon.name} />
        </ActionForm>
        {addon.status === 'active' ? (
          <ActionForm
            button="Retire this add-on"
            danger
            send={() => api.updateAddon(addon.id, { status: 'retired' })}
            onDone={onChange}
          >
            <p className="muted">
              Nobody can add it any more. Businesses that have it keep it, and go on paying for it.
            </p>
          </ActionForm>
        ) : (
          <ActionForm
            button="Offer this add-on"
            send={() => api.updateAddon(addon.id, { status: 'active' })}
            onDone={onChange}
          >
            <p className="muted">Every business on one of its plans can add it from then on.</p>
          </ActionForm>
        )}
      </details>
    </Card>
  );
}

const limitWords = (key: LimitKey, value: string | null) =>
  value === 'platform'
    ? 'the platform’s cap'
    : limitAmount(key, value === null ? null : BigInt(value));

function Gives({ name, on }: { name: string; on: OnPlan }) {
  const gives = [
    ...FEATURE_KEYS.filter((key) => on.features.includes(key)).map((key) => FEATURE_NAMES[key]),
    ...LIMIT_KEYS.flatMap((key) => {
      const value = on.limits[key];
      return value === undefined ? [] : [`${LIMIT_NAMES[key]}: ${limitWords(key, value)}`];
    }),
  ];
  return (
    <div>
      {name}
      <br />
      <small className="muted">{gives.join(' · ') || 'Gives nothing yet'}</small>
    </div>
  );
}

/** BIL-13: one price, and what it gives on each plan it goes on. */
function TermsFields({ plans, terms }: { plans: Plans; terms?: AddonTermsInput }) {
  return (
    <>
      <Field label="Price for a station a month" hint="In naira, without VAT.">
        <input
          className="field num"
          name="price"
          inputMode="decimal"
          defaultValue={formatNaira(BigInt(terms?.pricePerStationKobo ?? '0'))}
          required
        />
      </Field>
      {plans.map((plan) => {
        const on = terms?.plans.find((each) => each.planId === plan.id);
        return (
          <fieldset key={plan.id} className="choices">
            <legend>{plan.name}</legend>
            <label>
              <input type="checkbox" name={`on:${plan.id}`} defaultChecked={!!on} /> Goes on{' '}
              {plan.name}
            </label>
            <details open={!!on}>
              <summary>What it gives on {plan.name}</summary>
              {FEATURE_KEYS.map((key) => (
                <label key={key}>
                  <input
                    type="checkbox"
                    name={`${plan.id}:feature:${key}`}
                    defaultChecked={!!on?.features.includes(key)}
                  />{' '}
                  {FEATURE_NAMES[key]}
                </label>
              ))}
              <div className="fields">
                {LIMIT_KEYS.map((key) => {
                  const value = on?.limits[key];
                  return (
                    <Field
                      key={key}
                      label={LIMIT_NAMES[key]}
                      hint={`${
                        key === 'ai_monthly_cap_kobo'
                          ? 'Naira, or platform to follow the platform’s cap'
                          : key === 'storage_gb'
                            ? 'GB, or unlimited'
                            : 'Number, or unlimited'
                      }${isPerStationLimit(key) ? '; for each station' : ''}. Empty: nothing.`}
                    >
                      <input
                        className="field num"
                        name={`${plan.id}:limit:${key}`}
                        defaultValue={value === undefined ? '' : limitText(key, value)}
                      />
                    </Field>
                  );
                })}
              </div>
            </details>
          </fieldset>
        );
      })}
    </>
  );
}

/** ADM-12: the cap of every add-on that follows the platform. */
function AiCap({ caps, onChange }: { caps: PlatformAddons['aiCaps']; onChange: () => void }) {
  return (
    <Card title="AI cap for the whole platform">
      <p>
        {caps[0] ? `${naira(caps[0].valueKobo)} a station a month.` : 'None is set.'}{' '}
        <span className="muted">It counts for every add-on that follows it.</span>
      </p>
      <Table
        caption="Caps so far"
        empty="None yet."
        rows={caps}
        rowKey={(row) => row.id}
        columns={[
          { label: 'Since', cell: (row) => dayText(row.createdAt) },
          { label: 'A station a month', cell: (row) => naira(row.valueKobo), figure: true },
          { label: 'Reason', cell: (row) => row.reason ?? '–' },
        ]}
      />
      <details>
        <summary>Change the cap</summary>
        <WithPreview<Omit<AiCapInput, 'reason'>>
          button="Change the cap"
          done={onChange}
          read={(fields) => {
            const value = parseNaira(fields.cap ?? '');
            if (value === null) throw new Error('Enter an amount in naira, like 10,000.');
            return { valueKobo: String(value), mode: fields.mode as 'renewal' | 'grandfather' };
          }}
          preview={api.previewAiCap}
          send={(input, reason) => api.setAiCap({ ...input, reason })}
        >
          <Field label="For a station a month" hint="In naira.">
            <input
              className="field num"
              name="cap"
              inputMode="decimal"
              defaultValue={formatNaira(BigInt(caps[0]?.valueKobo ?? '0'))}
              required
            />
          </Field>
          <ModeField />
        </WithPreview>
      </details>
    </Card>
  );
}
