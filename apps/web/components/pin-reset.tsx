// PLT-05, PLT-06 (CTO, 2 Jan 2027): a temporary PIN for somebody on the Staff page.
'use client';

import { useState, type FormEvent } from 'react';
import { isSimplePin, isValidPin, SIMPLE_PIN_TEXT } from '@dip-ledger/domain';
import type { StaffMember } from '../lib/api';
import { api } from './api-client';
import type { Act } from './useData';

export function PinReset({
  person,
  byOwner,
  act,
}: {
  person: StaffMember;
  /** An owner is looking: only they reset a manager's PIN. */
  byOwner: boolean;
  act: Act;
}) {
  const [pin, setPin] = useState('');
  if (!byOwner && person.roles.some(({ role }) => role === 'station_manager' || role === 'owner'))
    return <p className="muted sm">Only an owner can reset the PIN of a manager.</p>;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void act(
      () => api.resetPin(person.membershipId, pin),
      `Temporary PIN set. ${person.name} is told and must change it at next sign-in.`,
    ).then((ok) => ok && setPin(''));
  };
  const simple = isSimplePin(pin);
  return (
    <>
      <form onSubmit={submit} className="form-row">
        <input
          className="field grow"
          aria-label="Temporary PIN"
          aria-describedby="pin-rule"
          inputMode="numeric"
          placeholder="Temporary PIN (4-6 digits)"
          value={pin}
          onChange={(event) => setPin(event.target.value)}
        />
        <button type="submit" className="btn" disabled={!isValidPin(pin) || simple}>
          Reset PIN
        </button>
      </form>
      <p id="pin-rule" role="status" className="error-text sm">
        {simple ? SIMPLE_PIN_TEXT : ''}
      </p>
    </>
  );
}
