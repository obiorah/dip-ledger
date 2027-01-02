'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { ApiError } from '../../../lib/api';
import { LegalLinks } from '../../../components/legal';
import { api } from '../../../components/api-client';

/**
 * PLT-04: the link in an invitation email. Someone who already has a Dip Ledger account just joins;
 * someone new chooses a password first (the API answers PASSWORD_REQUIRED).
 */
export default function AcceptInvitationPage() {
  const [needsPassword, setNeedsPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(false);

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const params = new URLSearchParams(window.location.search);
    const tenantId = params.get('tenant') ?? '';
    const token = params.get('token') ?? '';
    setBusy(true);
    setMessage(null);
    try {
      await api.acceptInvitation({ tenantId, token, ...(password ? { password } : {}) });
      setAccepted(true);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'PASSWORD_REQUIRED') {
        setNeedsPassword(true);
        setMessage(needsPassword ? error.message : null);
      } else {
        setMessage(
          error instanceof Error ? error.message : 'This invitation could not be accepted.',
        );
      }
    } finally {
      setBusy(false);
    }
  };

  if (accepted) {
    return (
      <main className="auth">
        <div className="card auth-card">
          <h1>You have joined</h1>
          <p>
            <Link href="/sign-in">Sign in</Link> to start.
          </p>
        </div>
      </main>
    );
  }

  return (
    <main className="auth">
      <div className="card auth-card">
        <h1>Accept your invitation</h1>
        <form onSubmit={(event) => void submit(event)} className="setup-form">
          {needsPassword ? (
            <label className="form-field">
              Choose a password (at least 8 characters)
              <input
                className="field"
                type="password"
                autoComplete="new-password"
                minLength={8}
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
          ) : null}
          {message ? (
            <p className="error-text" role="alert">
              {message}
            </p>
          ) : null}
          <button type="submit" className="btn" disabled={busy}>
            {needsPassword ? 'Set password and join' : 'Accept invitation'}
          </button>
        </form>
        <LegalLinks />
      </div>
    </main>
  );
}
