'use client';

import { type ReactNode } from 'react';
import {
  ZEPTOMAIL_HOSTS,
  ZEPTOMAIL_PORTS,
  type EmailSettingsInput,
  type PaystackSettingsInput,
  type ProviderSettings,
} from '@dip-ledger/contracts';
import { api } from '../lib/api';
import { dayText, timeText } from '../lib/text';
import { ActionForm, Card, Chip, Facts, Field, Problem, useLoad } from './ui';

// ADM-09, ADR 0032. A secret is typed here once and never comes back: what is set is shown by its last characters.

type Fields = Record<string, string>;
const confirmOf = ({ password, code }: Fields) => ({ password: password!, code: code! });
const wordOf = ({ word }: Fields) => (word ? { word } : {});

/** Asked again for every change. */
function Confirm({ live = false }: { live?: boolean }) {
  return (
    <div className="fields">
      <Field label="Your password">
        <input
          className="field"
          type="password"
          name="password"
          autoComplete="current-password"
          required
        />
      </Field>
      <Field label="A new code from your code app">
        <input
          className="field num"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="\d{6}"
          required
        />
      </Field>
      {live ? (
        <Field
          label="Only to start real payments"
          hint="Type LIVE the first time you use a live key."
        >
          <input className="field" name="word" autoComplete="off" />
        </Field>
      ) : null}
    </div>
  );
}

const Secret = ({
  name,
  label,
  hint,
  required,
}: {
  name: string;
  label: string;
  hint?: string | undefined;
  required?: boolean;
}) => (
  <Field label={label} {...(hint ? { hint } : {})}>
    <input
      className="field"
      type="password"
      name={name}
      autoComplete="off"
      spellCheck={false}
      required={required}
    />
  </Field>
);

const keep = (last4: string | null) => (last4 ? 'Empty: the one in use stays.' : undefined);

function inUse({ source, set }: ProviderSettings['email'] | ProviderSettings['paystack']): string {
  if (source === 'none') return 'Nothing is set';
  if (source === 'environment')
    return set
      ? `The settings on the server, since ${dayText(set.at)} (${set.by})`
      : 'The settings on the server';
  return `Set on ${dayText(set!.at)} by ${set!.by}, ends in ${set!.secretLast4}`;
}

function GoBack({
  before,
  live,
  send,
  onDone,
}: {
  before: ProviderSettings['email']['before'];
  live?: boolean;
  send: (fields: Fields) => Promise<unknown>;
  onDone: () => void;
}) {
  if (!before) return null;
  return (
    <details>
      <summary>Go back to the one before</summary>
      <ActionForm button="Go back" done="Done." danger send={send} onDone={onDone}>
        <p>
          That is {before.text}. It is checked first. You can do this until {timeText(before.until)}
          .
        </p>
        <Confirm live={live ?? false} />
      </ActionForm>
    </details>
  );
}

export function Providers() {
  const { data, error, reload } = useLoad(api.providers);
  return (
    <>
      {error ? <Problem>{error}</Problem> : null}
      {data ? <ProvidersView settings={data} onChange={reload} /> : null}
    </>
  );
}

export function ProvidersView({
  settings: { changeable, paystack, email },
  onChange,
}: {
  settings: ProviderSettings;
  onChange: () => void;
}) {
  const closed: ReactNode = changeable ? null : (
    <p className="muted">
      This server cannot keep secrets yet, so they cannot be set here. README, “Platform console”,
      says what it needs.
    </p>
  );
  return (
    <div className="columns">
      <Card title="Payments">
        <Facts
          items={[
            ['In use', inUse(paystack)],
            [
              'Mode',
              paystack.mode ? (
                <Chip
                  name={paystack.mode === 'live' ? 'Live' : 'Test'}
                  look={paystack.mode === 'live' ? 'closed' : 'wait'}
                />
              ) : (
                '–'
              ),
            ],
            ['Public key', paystack.publicKey ?? '–'],
            [
              'Webhook signing secret',
              paystack.signingLast4 ? `Set, ends in ${paystack.signingLast4}` : '–',
            ],
            ['Webhook address to copy into Paystack', paystack.webhookUrl],
            [
              'Last webhook received',
              paystack.lastWebhookAt ? timeText(paystack.lastWebhookAt) : 'None yet',
            ],
          ]}
        />
        {paystack.mode === null ? (
          <p className="muted">
            Until a key is set, owners see that online payment is not set up yet. Bank transfer
            works.
          </p>
        ) : (
          <ActionForm
            button="Check the connection"
            done="Paystack accepts the key."
            send={api.checkPaystack}
          />
        )}
        {closed ?? (
          <>
            <h3>{paystack.source === 'console' ? 'Change the keys' : 'Set the keys'}</h3>
            <ActionForm
              key={paystack.set?.at ?? 'first'}
              button="Check and save"
              done="Saved and in use. Every admin gets an email."
              send={(fields) =>
                api.savePaystack({
                  publicKey: fields.publicKey!,
                  secretKey: fields.secretKey!,
                  signingSecret: fields.signingSecret!,
                  ...wordOf(fields),
                  confirm: confirmOf(fields),
                } satisfies PaystackSettingsInput)
              }
              onDone={onChange}
            >
              <div className="fields">
                <Field label="Public key">
                  <input
                    className="field num"
                    name="publicKey"
                    defaultValue={paystack.publicKey ?? ''}
                    autoComplete="off"
                    spellCheck={false}
                    required
                  />
                </Field>
                <Secret
                  name="secretKey"
                  label="Secret key"
                  hint={keep(paystack.source === 'console' ? paystack.set!.secretLast4 : null)}
                  required={paystack.source !== 'console'}
                />
                <Secret
                  name="signingSecret"
                  label="Webhook signing secret"
                  hint={
                    keep(paystack.signingLast4) ??
                    'From Paystack, where your account has one. Without it the secret key is used.'
                  }
                />
              </div>
              <Confirm live={paystack.mode !== 'live'} />
            </ActionForm>
            <GoBack
              before={paystack.before}
              live={paystack.mode !== 'live'}
              send={(fields) =>
                api.goBack('paystack', { ...wordOf(fields), confirm: confirmOf(fields) })
              }
              onDone={onChange}
            />
          </>
        )}
      </Card>

      <Card title="Email">
        <Facts
          items={[
            ['In use', inUse(email)],
            ['Mail server', email.host ? `${email.host}, port ${email.port}` : '–'],
            ['User name', email.user ?? '–'],
            ['Sender', email.senderAddress ? `${email.senderName} (${email.senderAddress})` : '–'],
            ['Replies go to', email.replyTo ?? '–'],
            ['Last email sent', email.lastSentAt ? timeText(email.lastSentAt) : 'None yet'],
            [
              'Last failure',
              email.lastFailure
                ? `${timeText(email.lastFailure.at)}: ${email.lastFailure.text}`
                : 'None',
            ],
          ]}
        />
        <ActionForm
          button="Send me a test email"
          done="Sent. Look in your inbox."
          send={api.testEmail}
          onDone={onChange}
        />
        {closed ?? (
          <>
            <h3>{email.source === 'console' ? 'Change the details' : 'Set up ZeptoMail'}</h3>
            <ActionForm
              key={email.set?.at ?? 'first'}
              button="Check and save"
              done="Saved and in use. Every admin gets an email."
              send={(fields) =>
                api.saveEmail({
                  host: fields.host as EmailSettingsInput['host'],
                  port: Number(fields.port) as EmailSettingsInput['port'],
                  user: fields.user!,
                  password: fields.secret!,
                  senderName: fields.senderName!,
                  senderAddress: fields.senderAddress!,
                  replyTo: fields.replyTo!,
                  confirm: confirmOf(fields),
                })
              }
              onDone={onChange}
            >
              <div className="fields">
                <Field label="Mail server">
                  <select className="field" name="host" defaultValue={email.host ?? undefined}>
                    {ZEPTOMAIL_HOSTS.map((host) => (
                      <option key={host}>{host}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Port">
                  <select className="field" name="port" defaultValue={email.port ?? undefined}>
                    {ZEPTOMAIL_PORTS.map((port) => (
                      <option key={port}>{port}</option>
                    ))}
                  </select>
                </Field>
                <Field label="User name" hint="ZeptoMail’s is emailapikey.">
                  <input
                    className="field"
                    name="user"
                    defaultValue={email.user ?? ''}
                    autoComplete="off"
                    required
                  />
                </Field>
                <Secret
                  name="secret"
                  label="Password or token"
                  hint={keep(email.source === 'console' ? email.set!.secretLast4 : null)}
                  required={email.source !== 'console'}
                />
                <Field label="Sender’s name">
                  <input
                    className="field"
                    name="senderName"
                    defaultValue={email.senderName ?? ''}
                    required
                  />
                </Field>
                <Field label="Sender’s address" hint="On a domain ZeptoMail has verified.">
                  <input
                    className="field"
                    type="email"
                    name="senderAddress"
                    defaultValue={email.senderAddress ?? ''}
                    required
                  />
                </Field>
                <Field label="Replies go to" hint="May be empty.">
                  <input
                    className="field"
                    type="email"
                    name="replyTo"
                    defaultValue={email.replyTo ?? ''}
                  />
                </Field>
              </div>
              <Confirm />
            </ActionForm>
            <GoBack
              before={email.before}
              send={(fields) => api.goBack('email', { confirm: confirmOf(fields) })}
              onDone={onChange}
            />
          </>
        )}
      </Card>
    </div>
  );
}
