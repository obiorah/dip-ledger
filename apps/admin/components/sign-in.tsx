'use client';

import { useEffect, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { QrCode } from './QrCode';
import { ActionForm, Field } from './ui';

type Step =
  | { at: 'password' }
  | { at: 'code' }
  | { at: 'recovery' }
  /** Signed in with the password alone, and no code app yet. */
  | { at: 'set_up'; password?: string }
  | { at: 'scan'; uri: string; codes: string[] };

/** ADM-01: email and password, then the code of the admin's phone; the first time, setting that up. */
export function SignIn() {
  const [step, setStep] = useState<Step>({ at: 'password' });
  useEffect(() => {
    api.me().then(
      (me) => (me.ready ? enter() : setStep({ at: 'set_up' })),
      () => undefined,
    );
  }, []);

  return (
    <div className="narrow card">
      <h1>{step.at === 'scan' || step.at === 'set_up' ? 'Set up your code app' : 'Sign in'}</h1>
      {step.at === 'password' ? (
        <ActionForm
          key="password"
          button="Continue"
          send={async ({ email, password }) => {
            const { next } = await api.signIn(email!, password!);
            if (next === 'code') setStep({ at: 'code' });
            else await begin(password!, setStep);
          }}
        >
          <Field label="Email">
            <input className="field" name="email" type="email" autoComplete="username" required />
          </Field>
          <Field label="Password">
            <input
              className="field"
              name="password"
              type="password"
              autoComplete="current-password"
              required
            />
          </Field>
        </ActionForm>
      ) : null}

      {step.at === 'code' ? (
        <>
          <ActionForm
            key="code"
            button="Sign in"
            send={async ({ code }) => {
              await api.enterCode(code!);
              enter();
            }}
          >
            <CodeField />
          </ActionForm>
          <button className="link" onClick={() => setStep({ at: 'recovery' })}>
            I don’t have my phone
          </button>
        </>
      ) : null}

      {step.at === 'recovery' ? (
        <ActionForm
          key="recovery"
          button="Sign in"
          send={async ({ code }) => {
            await api.enterRecoveryCode(code!);
            enter();
          }}
        >
          <Field label="Recovery code" hint="One of the codes you kept. Each works once.">
            <input className="field num" name="code" autoComplete="off" autoFocus required />
          </Field>
        </ActionForm>
      ) : null}

      {step.at === 'set_up' ? (
        <ActionForm
          key="set_up"
          button="Continue"
          send={({ password }) => begin(password!, setStep)}
        >
          <p>The console needs a code from your phone each time you sign in.</p>
          <Field label="Your password again">
            <input
              className="field"
              name="password"
              type="password"
              autoComplete="current-password"
              required
            />
          </Field>
        </ActionForm>
      ) : null}

      {step.at === 'scan' ? <Scan uri={step.uri} codes={step.codes} /> : null}
    </div>
  );
}

const enter = () => window.location.assign('/');

async function begin(password: string, setStep: (step: Step) => void) {
  const { totpURI, backupCodes } = await api.setUpCodes(password);
  setStep({ at: 'scan', uri: totpURI, codes: backupCodes });
}

const CodeField = () => (
  <Field label="6-digit code" hint="From the code app on your phone.">
    <input
      className="field num"
      name="code"
      inputMode="numeric"
      pattern="[0-9]{6}"
      maxLength={6}
      autoComplete="one-time-code"
      autoFocus
      required
    />
  </Field>
);

export function Scan({ uri, codes }: { uri: string; codes: string[] }) {
  return (
    <>
      <p>1. Scan this with a code app on your phone, such as Google Authenticator or 1Password.</p>
      <QrCode value={uri} label="QR code for your code app" />
      <details>
        <summary>I can’t scan it</summary>
        <p>
          Enter this key in the app:{' '}
          <span className="num key">{new URL(uri).searchParams.get('secret')}</span>
        </p>
      </details>
      <p>
        2. Keep these recovery codes somewhere safe. Each signs you in once if you lose your phone.
      </p>
      <RecoveryCodes codes={codes} />
      <p>3. Enter the code the app shows.</p>
      <ActionForm
        button="Finish"
        send={async ({ code }) => {
          try {
            await api.enterCode(code!);
          } catch (error) {
            // The codes on the screen stay good; the session may have ended meanwhile.
            if (error instanceof ApiError && error.code === 'CODE_USED') return enter();
            throw error;
          }
          enter();
        }}
      >
        <CodeField />
      </ActionForm>
    </>
  );
}

export const RecoveryCodes = ({ codes }: { codes: string[] }) => (
  <ul className="codes num" aria-label="Recovery codes">
    {codes.map((code) => (
      <li key={code}>{code}</li>
    ))}
  </ul>
);
