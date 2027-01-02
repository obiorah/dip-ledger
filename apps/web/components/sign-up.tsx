'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import type { SignUpInput } from '@dip-ledger/contracts';
import { LegalLinks, LegalTick } from './legal';
import { NO_NUMBERS, NumberFields, OffersTick, type TypedNumbers } from './numbers';

type Texts = Omit<SignUpInput, 'stationCount' | 'phone' | 'whatsapp' | 'marketing' | 'accepted'> & {
  stationCount: string;
};
/** The form as typed; the page turns it into what the API takes. */
export type SignUpValues = Texts & {
  numbers: TypedNumbers;
  offers: boolean;
  accepted: boolean;
};

const EMPTY: SignUpValues = {
  name: '',
  email: '',
  numbers: NO_NUMBERS,
  offers: false,
  accepted: false,
  password: '',
  businessName: '',
  stationCount: '1',
};

/** Runs one action at a time and keeps what went wrong. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await action();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return { busy, message, run };
}

function Problem({ message }: { message: string | null }) {
  return message ? (
    <p className="error-text" role="alert">
      {message}
    </p>
  ) : null;
}

/** ONB-01: who is signing up, and for which business. */
export function SignUpForm({
  initial,
  trialDays,
  onSubmit,
}: {
  initial: SignUpValues | null;
  /** ADM-05; null until the server has said it. */
  trialDays: number | null;
  onSubmit: (values: SignUpValues) => Promise<void>;
}) {
  const [values, setValues] = useState(initial ?? EMPTY);
  const { busy, message, run } = useAction();
  const input = (key: keyof Texts) => ({
    className: 'field',
    required: true,
    value: values[key],
    onChange: (event: { target: { value: string } }) =>
      setValues((now) => ({ ...now, [key]: event.target.value })),
  });
  return (
    <>
      <h1>Start your free trial</h1>
      <p className="muted">
        {trialDays === null ? 'Up' : `${trialDays} days, up`} to 3 stations. No card needed.
      </p>
      <form
        className="setup-form"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void run(() => onSubmit(values));
        }}
      >
        <label className="form-field">
          Your name
          <input {...input('name')} autoComplete="name" maxLength={120} />
        </label>
        <label className="form-field">
          Email
          <input {...input('email')} type="email" autoComplete="email" />
        </label>
        <NumberFields
          needed
          value={values.numbers}
          onChange={(numbers) => setValues((now) => ({ ...now, numbers }))}
        />
        <label className="form-field">
          Password (at least 8 characters)
          <input
            {...input('password')}
            type="password"
            autoComplete="new-password"
            minLength={8}
            maxLength={128}
          />
        </label>
        <label className="form-field">
          Name of the business
          <input {...input('businessName')} autoComplete="organization" maxLength={120} />
        </label>
        <label className="form-field">
          Number of stations
          <input {...input('stationCount')} type="number" inputMode="numeric" min={1} max={1000} />
        </label>
        <OffersTick
          agreed={values.offers}
          onChange={(offers) => setValues((now) => ({ ...now, offers }))}
        />
        <LegalTick
          accepted={values.accepted}
          onChange={(accepted) => setValues((now) => ({ ...now, accepted }))}
        />
        <Problem message={message} />
        <button type="submit" className="btn" disabled={busy}>
          Email me a code
        </button>
      </form>
      <p className="muted">
        Already have an account? <Link href="/sign-in">Sign in</Link>
      </p>
      <LegalLinks />
    </>
  );
}

/** ONB-01: the 6-digit code that proves the address. */
export function SignUpCode({
  email,
  onVerify,
  onResend,
  onBack,
}: {
  email: string;
  onVerify: (code: string) => Promise<void>;
  onResend: () => Promise<void>;
  onBack: () => void;
}) {
  const [code, setCode] = useState('');
  const [sentAgain, setSentAgain] = useState(false);
  const { busy, message, run } = useAction();
  return (
    <>
      <h1>Check your email</h1>
      <p>
        We sent a 6-digit code to <strong>{email}</strong>.
      </p>
      <form
        className="setup-form"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void run(() => onVerify(code));
        }}
      >
        <label className="form-field">
          6-digit code from your email
          <input
            className="field"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            maxLength={6}
            required
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
        </label>
        <Problem message={message} />
        {sentAgain && !message ? <p role="status">We sent another code.</p> : null}
        <button type="submit" className="btn" disabled={busy}>
          Create my business
        </button>
        <button
          type="button"
          className="btn alt"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              setSentAgain(false);
              await onResend();
              setCode('');
              setSentAgain(true);
            })
          }
        >
          Send another code
        </button>
        <button type="button" className="btn alt" disabled={busy} onClick={onBack}>
          Change my details
        </button>
      </form>
    </>
  );
}

/** PLT-08: one login for every business. Shown only after the code proved the address. */
export function AccountExists() {
  return (
    <>
      <h1>Your new business is ready</h1>
      <p>
        You already have a Dip Ledger account with this email. Sign in with your usual password,
        then choose the new business.
      </p>
      <div className="auth-actions">
        <Link className="btn" href="/sign-in">
          Sign in
        </Link>
      </div>
    </>
  );
}
