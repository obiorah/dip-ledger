'use client';

import { useState } from 'react';
import type { CompanySettings, PlatformSettings } from '@dip-ledger/contracts';
import { api } from '../lib/api';
import { basisPoints, dayText, percent, timeText } from '../lib/text';
import { useMe } from './Shell';
import { Providers } from './providers';
import { RecoveryCodes, Scan } from './sign-in';
import { ActionForm, Card, Chip, Field, Problem, Reason, Table, useLoad } from './ui';

const COMPANY: readonly [keyof CompanySettings, string, string?][] = [
  ['legal_name', 'Legal name'],
  ['legal_address', 'Address'],
  ['tin', 'Tax number (TIN)'],
  ['billing_email', 'Email for billing questions'],
  ['support_phone', 'Support phone', 'For calls, like 0803 123 4567'],
  ['support_whatsapp', 'Support WhatsApp'],
  ['support_email', 'Support email'],
  ['bank_name', 'Bank'],
  ['bank_account_name', 'Account name'],
  ['bank_account_number', 'Account number', '10 digits'],
];

/** ADM-09, and the admin's own account (ADM-01). */
export function Settings() {
  const { data, error, reload } = useLoad(api.settings);
  return (
    <>
      <h1>Settings</h1>
      {error ? <Problem>{error}</Problem> : null}
      {data ? <PlatformSettingsView settings={data} onChange={reload} /> : null}
      <Providers />
      <Account />
    </>
  );
}

const inForce = (current: boolean) =>
  current ? <Chip name="In force" look="closed" /> : <span className="muted">–</span>;

export function PlatformSettingsView({
  settings,
  onChange,
}: {
  settings: PlatformSettings;
  onChange: () => void;
}) {
  const { company, vatRates, minAppVersions } = settings;
  const missing = !company.legal_name || !company.legal_address || !company.tin;
  return (
    <>
      <Card title="Dip Ledger’s own details">
        {missing ? (
          <Problem>
            Nobody can pay until the legal name, the address and the TIN are here: every invoice
            shows them.
          </Problem>
        ) : null}
        <ActionForm
          key={JSON.stringify(company)}
          button="Save"
          done="Saved."
          send={(fields) => api.saveCompany(fields as CompanySettings)}
          onDone={onChange}
        >
          <div className="fields">
            {COMPANY.map(([key, label, hint]) => (
              <Field key={key} label={label} hint={hint}>
                <input className="field" name={key} defaultValue={company[key]} />
              </Field>
            ))}
          </div>
          <p className="muted">
            Owners see the support details on invoices and on their Billing page, and the bank
            account when they pay a year by transfer. Invoices already made keep the details they
            had.
          </p>
        </ActionForm>
      </Card>

      <div className="columns">
        <Card title="Free trial">
          <p className="muted">
            For businesses that sign up from now on. A trial that has started keeps its end.
          </p>
          <ActionForm
            button="Save the length"
            done="Saved."
            send={({ days }) => api.setTrialDays(Number(days))}
            onDone={onChange}
          >
            <Field label="Days">
              <input
                key={settings.trialDays}
                className="field num"
                name="days"
                type="number"
                min={1}
                max={365}
                defaultValue={settings.trialDays}
                required
              />
            </Field>
          </ActionForm>
        </Card>
        <Card title="Sign-up">
          <p className="muted">
            The most sign-up codes sent by email in an hour, over all sign-ups. When they are used
            up, new customers are asked to try again later and every admin gets an email.
          </p>
          <ActionForm
            button="Save the limit"
            done="Saved."
            send={({ perHour }) => api.setSignUpEmails(Number(perHour))}
            onDone={onChange}
          >
            <Field label="Emails an hour">
              <input
                key={settings.signUpEmailsPerHour}
                className="field num"
                name="perHour"
                type="number"
                min={10}
                max={10000}
                defaultValue={settings.signUpEmailsPerHour}
                required
              />
            </Field>
          </ActionForm>
        </Card>
        <Card title="VAT rate">
          <Table
            caption="VAT rates"
            empty="None."
            rows={vatRates}
            rowKey={(row) => row.from}
            columns={[
              { label: 'Rate', figure: true, cell: (row) => percent(row.rateBp) },
              { label: 'From', cell: (row) => dayText(row.from) },
              { label: 'Now', cell: (row) => inForce(row.current) },
              { label: 'Reason', cell: (row) => row.reason },
            ]}
          />
          <h3>A new rate</h3>
          <ActionForm
            button="Add the rate"
            done="Added."
            send={({ rate, from, reason }) => {
              const rateBp = basisPoints(rate!);
              if (rateBp === null) throw new Error('Enter the rate in percent, such as 7.5.');
              return api.addVatRate({ rateBp, from: from!, reason: reason! });
            }}
            onDone={onChange}
          >
            <Field label="Rate (%)">
              <input className="field num" name="rate" inputMode="decimal" required />
            </Field>
            <Field label="From" hint="Tomorrow or later. It counts for every business’s sales too.">
              <input className="field" type="date" name="from" required />
            </Field>
            <Reason hint="Kept in the admin log." />
          </ActionForm>
        </Card>

        <Card title="Lowest station app version">
          <p className="muted">
            An older app must be updated before it sends its records. They stay on the phone until
            then.
          </p>
          <Table
            caption="Lowest app versions"
            empty="Every version may be used."
            rows={minAppVersions}
            rowKey={(row) => `${row.from}${row.version}`}
            columns={[
              { label: 'Version', cell: (row) => row.version ?? 'Every version' },
              { label: 'From', cell: (row) => timeText(row.from) },
              { label: 'Now', cell: (row) => inForce(row.current) },
              { label: 'Reason', cell: (row) => row.reason },
            ]}
          />
          <h3>A new one</h3>
          <ActionForm
            button="Set the version"
            done="Set."
            send={({ version, from, reason }) =>
              api.addMinAppVersion({
                version: version || null,
                ...(from ? { from } : {}),
                reason: reason!,
              })
            }
            onDone={onChange}
          >
            <Field label="Lowest version" hint="Such as 1.4.0. Empty: every version.">
              <input className="field num" name="version" pattern="\d+\.\d+\.\d+" />
            </Field>
            <Field label="From" hint="Empty: at once.">
              <input className="field" type="date" name="from" />
            </Field>
            <Reason hint="Kept in the admin log." />
          </ActionForm>
        </Card>
      </div>
    </>
  );
}

const Password = ({ name = 'password', label = 'Your password', fresh = false }) => (
  <Field label={label}>
    <input
      className="field"
      type="password"
      name={name}
      autoComplete={fresh ? 'new-password' : 'current-password'}
      minLength={fresh ? 12 : undefined}
      required
    />
  </Field>
);

function Account() {
  const me = useMe();
  const [codes, setCodes] = useState<string[] | null>(null);
  const [phone, setPhone] = useState<{ totpURI: string; backupCodes: string[] } | null>(null);
  return (
    <Card title="Your account">
      <p>{me.email}</p>
      <div className="columns">
        <div>
          <h3>Change your password</h3>
          <ActionForm
            button="Change the password"
            done="Changed. Other browsers are signed out."
            send={({ current, next }) => api.changePassword(current!, next!)}
          >
            <Password name="current" label="Your password now" />
            <Password name="next" label="New password (12 characters or more)" fresh />
          </ActionForm>
        </div>
        <div>
          <h3>New recovery codes</h3>
          <ActionForm
            button="Make new codes"
            send={async ({ password }) =>
              setCodes((await api.newRecoveryCodes(password!)).backupCodes)
            }
          >
            <Password />
          </ActionForm>
          {codes ? (
            <>
              <p>Keep these. The old ones no longer work.</p>
              <RecoveryCodes codes={codes} />
            </>
          ) : null}
        </div>
        <div>
          <h3>Another phone</h3>
          {phone ? (
            <Scan uri={phone.totpURI} codes={phone.backupCodes} onDone={() => setPhone(null)} />
          ) : (
            <ActionForm
              button="Set up another phone"
              send={async ({ password }) => setPhone(await api.setUpCodes(password!))}
            >
              <p>The code app on your old phone stops working.</p>
              <Password />
            </ActionForm>
          )}
        </div>
      </div>
    </Card>
  );
}
