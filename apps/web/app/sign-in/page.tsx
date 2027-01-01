'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { api } from '../../components/api-client';
import { Switch } from '../../components/ui';

type Mode = 'password' | 'code';

/** PLT-03: sign in with email and password, or with a 6-digit code sent by email. */
export default function SignInPage() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>('password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await action();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not sign in.');
    } finally {
      setBusy(false);
    }
  };

  const done = () => {
    const next = new URLSearchParams(window.location.search).get('next');
    // Only a path on this site, never another origin.
    router.replace(next?.startsWith('/') && !next.startsWith('//') ? next : '/');
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      if (mode === 'password') {
        await api.signInWithPassword(email, password);
        done();
      } else if (!codeSent) {
        await api.sendEmailCode(email);
        setCodeSent(true);
      } else {
        await api.signInWithCode(email, code);
        done();
      }
    });
  };

  const switchMode = (next: Mode) => {
    setMode(next);
    setCodeSent(false);
    setMessage(null);
  };

  return (
    <main className="auth">
      <div className="card auth-card">
        {/* NFR-16: the "by Brunze" lockup, 240 px wide (never under 200). */}
        <Image
          className="lockup"
          src="/brand/dipledger-lockup.svg"
          alt="Dip Ledger by Brunze"
          width={240}
          height={71}
          priority
          unoptimized
        />
        <h1>Sign in to Dip Ledger</h1>
        <Switch
          label="How to sign in"
          options={[
            { value: 'password', label: 'Password' },
            { value: 'code', label: 'Email me a code' },
          ]}
          value={mode}
          onChange={switchMode}
        />
        <form onSubmit={submit} className="setup-form">
          <label className="form-field">
            Email
            <input
              className="field"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          {mode === 'password' ? (
            <label className="form-field">
              Password
              <input
                className="field"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
          ) : null}
          {mode === 'code' && codeSent ? (
            <label className="form-field">
              6-digit code from your email
              <input
                className="field"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d{6}"
                required
                value={code}
                onChange={(event) => setCode(event.target.value)}
              />
            </label>
          ) : null}
          {message ? (
            <p className="error-text" role="alert">
              {message}
            </p>
          ) : null}
          <button type="submit" className="btn" disabled={busy}>
            {mode === 'code' && !codeSent ? 'Send code' : 'Sign in'}
          </button>
        </form>
        <p className="muted">
          New to Dip Ledger? <Link href="/sign-up">Start a free trial</Link>
        </p>
      </div>
    </main>
  );
}
