'use client';

import { useState, type FormEvent } from 'react';
import type { CreatedInvitation, Station } from '../lib/api';
import { formatLagos } from '../lib/time';
import { api } from './api-client';
import { NO_NUMBERS, NumberFields, numbersToSend } from './numbers';
import { QrCode } from './QrCode';
import { parseRoleChoice, roleChoices } from './staff';
import type { Act } from './useData';

/** PLT-04, ROLE-02: invites one person with one role, by email or with a code for the station app. */
export function InviteForm({ act: run, stations }: { act: Act; stations: Station[] }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [roleChoice, setRoleChoice] = useState('');
  const [numbers, setNumbers] = useState(NO_NUMBERS);
  const forManager = parseRoleChoice(roleChoice)?.role === 'station_manager';
  const [created, setCreated] = useState<(CreatedInvitation & { name: string }) | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const role = parseRoleChoice(roleChoice);
    if (!role) return;
    const { phone, whatsapp } = numbersToSend(numbers);
    const input = {
      name: name.trim(),
      roles: [role],
      ...(email ? { email } : {}),
      ...(phone ? { phone } : {}),
      ...(whatsapp ? { whatsapp } : {}),
    };
    void run(
      async () => {
        const result = await api.invite(input);
        setCreated({ ...result, name: input.name });
      },
      email ? `Invitation emailed to ${email}.` : 'Invitation created.',
    ).then((ok) => {
      if (ok) {
        setName('');
        setEmail('');
        setNumbers(NO_NUMBERS);
      }
    });
  };

  // PLT-04: a code is shown once, so it stays until Done is pressed, in place of the form.
  if (created?.code) {
    return (
      <div className="one-time-code" aria-label="Invite code">
        <p>
          Code for {created.name}, shown only once. They enter it in the station app (or scan it) to
          choose their PIN. It expires {formatLagos(created.expiresAt)}.
        </p>
        <p className="code">{created.code}</p>
        <QrCode value={created.code} label={`Invite code ${created.code}`} />
        <button type="button" className="btn" onClick={() => setCreated(null)}>
          Done
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="setup-form">
      <label className="form-field">
        Name
        <input
          className="field"
          required
          maxLength={120}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label className="form-field">
        Email (leave empty to get a code for the station app instead)
        <input
          className="field"
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
      </label>
      <label className="form-field">
        Role
        <select
          className="field"
          value={roleChoice}
          onChange={(event) => setRoleChoice(event.target.value)}
          required
        >
          <option value="">Choose a role…</option>
          {roleChoices(stations).map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
      </label>
      {forManager ? (
        <NumberFields value={numbers} onChange={setNumbers} needed of="theirs" />
      ) : null}
      <button type="submit" className="btn">
        Send invitation
      </button>
    </form>
  );
}
