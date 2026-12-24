'use client';

import { PageHead } from '../../../components/PageHead';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { isValidPin } from '@dip-ledger/domain';
import type { CreatedInvitation, Device, Invitation, StaffMember, Station } from '../../../lib/api';
import { can } from '../../../lib/session';
import { formatLagos } from '../../../lib/time';
import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import { QrCode } from '../../../components/QrCode';
import {
  InvitationTable,
  parseRoleChoice,
  roleChoices,
  roleLabel,
  StaffTable,
  StatusForm,
} from '../../../components/staff';

/** PLT-04 to PLT-10, ROLE-01 to ROLE-04: staff, their roles and PINs, and invitations. */
export default function StaffPage() {
  const { me, stations, stationName } = useOffice();
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const mayInvite = can(me, 'staff.invite');

  const fetchAll = useCallback(
    () =>
      Promise.all([
        api.staff(),
        mayInvite ? api.invitations() : Promise.resolve([]),
        can(me, 'device.register') ? api.devices() : Promise.resolve([]),
      ]).catch((error: unknown) =>
        error instanceof Error ? error : new Error('Could not load the staff list.'),
      ),
    [me, mayInvite],
  );

  const show = useCallback((result: Awaited<ReturnType<typeof fetchAll>>) => {
    if (result instanceof Error) {
      setMessage({ kind: 'error', text: errorText(result) });
      return;
    }
    const [people, invites, tills] = result;
    setStaff(people);
    setInvitations(invites);
    setDevices(tills.filter((device) => device.revokedAt === null));
  }, []);

  const load = useCallback(() => fetchAll().then(show), [fetchAll, show]);

  useEffect(() => {
    let live = true;
    void fetchAll().then((result) => {
      if (live) show(result);
    });
    return () => {
      live = false;
    };
  }, [fetchAll, show]);

  /** Runs an action, reports the outcome and reloads. */
  const act = async (action: () => Promise<unknown>, done: string) => {
    setMessage(null);
    try {
      await action();
      setMessage({ kind: 'ok', text: done });
      await load();
      return true;
    } catch (error) {
      setMessage({ kind: 'error', text: errorText(error) });
      return false;
    }
  };

  const selected = staff.find((person) => person.membershipId === selectedId) ?? null;

  return (
    <>
      <PageHead title="Staff" />
      {message ? (
        <p className={message.kind === 'error' ? 'error' : 'ok'} role="status">
          {message.text}
        </p>
      ) : null}
      <StaffTable
        staff={staff}
        stationName={stationName}
        selectedId={selectedId}
        onSelect={setSelectedId}
      />
      {selected ? (
        <ManagePerson
          key={selected.membershipId}
          person={selected}
          devices={devices}
          act={act}
          onClose={() => setSelectedId(null)}
        />
      ) : null}

      {mayInvite ? (
        <>
          <h2>Invite someone</h2>
          <InviteForm act={act} stations={stations} />
          <h2>Invitations</h2>
          <InvitationTable
            invitations={invitations}
            stationName={stationName}
            onRevoke={(id) => void act(() => api.revokeInvitation(id), 'Invitation revoked.')}
          />
        </>
      ) : null}
    </>
  );
}

type Act = (action: () => Promise<unknown>, done: string) => Promise<boolean>;

function ManagePerson({
  person,
  devices: tills,
  act: run,
  onClose,
}: {
  person: StaffMember;
  devices: Device[];
  act: Act;
  onClose: () => void;
}) {
  const { stations, stationName } = useOffice();
  const [roleChoice, setRoleChoice] = useState('');
  const [temporaryPin, setTemporaryPin] = useState('');
  const [deviceId, setDeviceId] = useState('');
  const [reason, setReason] = useState('');
  const inactive = person.deactivatedAt !== null;

  const addRole = (event: FormEvent) => {
    event.preventDefault();
    const role = parseRoleChoice(roleChoice);
    if (role) void run(() => api.assignRole(person.membershipId, role), 'Role given.');
  };
  const resetPin = (event: FormEvent) => {
    event.preventDefault();
    void run(
      () => api.resetPin(person.membershipId, temporaryPin),
      `Temporary PIN set. ${person.name} must change it at next sign-in.`,
    ).then((ok) => ok && setTemporaryPin(''));
  };
  const unlock = (event: FormEvent) => {
    event.preventDefault();
    void run(() => api.unlockPin(person.membershipId, deviceId), 'Unlocked on that device.');
  };
  const deactivate = (event: FormEvent) => {
    event.preventDefault();
    if (!window.confirm(`Deactivate ${person.name}? They are signed out everywhere now.`)) return;
    // The same reason box serves both actions, so it is cleared once one is done.
    void run(() => api.deactivate(person.membershipId, reason), `${person.name} deactivated.`).then(
      (ok) => ok && setReason(''),
    );
  };
  const reactivate = (event: FormEvent) => {
    event.preventDefault();
    void run(
      () => api.reactivate(person.membershipId, reason),
      `${person.name} reactivated. They can sign in again.`,
    ).then((ok) => ok && setReason(''));
  };

  return (
    <section className="panel" aria-label={`Manage ${person.name}`}>
      <h2>
        {person.name} {person.staffNumber ? `(${person.staffNumber})` : ''}
        <button type="button" className="link" onClick={onClose}>
          Close
        </button>
      </h2>
      {inactive ? (
        <p>Deactivated {formatLagos(person.deactivatedAt)}. Their records are kept.</p>
      ) : null}
      <h3>Roles</h3>
      <ul>
        {person.roles.map((role) => (
          <li key={role.id}>
            {roleLabel(role, stationName)}{' '}
            {!inactive ? (
              <button
                type="button"
                className="link"
                onClick={() =>
                  void run(() => api.revokeRole(person.membershipId, role.id), 'Role removed.')
                }
              >
                Remove
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {!inactive ? (
        <>
          <form onSubmit={addRole} className="row">
            <select
              aria-label="Role to give"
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
            <button type="submit">Give role</button>
          </form>

          <h3>PIN</h3>
          <form onSubmit={resetPin} className="row">
            <input
              aria-label="Temporary PIN"
              inputMode="numeric"
              placeholder="Temporary PIN (4-6 digits)"
              value={temporaryPin}
              onChange={(event) => setTemporaryPin(event.target.value)}
            />
            <button type="submit" disabled={!isValidPin(temporaryPin)}>
              Reset PIN
            </button>
          </form>
          {tills.length > 0 ? (
            <form onSubmit={unlock} className="row">
              <select
                aria-label="Device to unlock on"
                value={deviceId}
                onChange={(event) => setDeviceId(event.target.value)}
                required
              >
                <option value="">Locked out on device…</option>
                {tills.map((device) => (
                  <option key={device.id} value={device.id}>
                    {device.name} ({device.stationName})
                  </option>
                ))}
              </select>
              <button type="submit">Unlock</button>
            </form>
          ) : null}
        </>
      ) : null}
      <StatusForm
        inactive={inactive}
        reason={reason}
        onReason={setReason}
        onSubmit={inactive ? reactivate : deactivate}
      />
    </section>
  );
}

function InviteForm({ act: run, stations }: { act: Act; stations: Station[] }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [roleChoice, setRoleChoice] = useState('');
  const [created, setCreated] = useState<(CreatedInvitation & { name: string }) | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const role = parseRoleChoice(roleChoice);
    if (!role) return;
    const input = { name: name.trim(), roles: [role], ...(email ? { email } : {}) };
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
      }
    });
  };

  return (
    <>
      <form onSubmit={submit} className="stack">
        <label>
          Name
          <input
            required
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label>
          Email (leave empty to get a code for the station app instead)
          <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} />
        </label>
        <label>
          Role
          <select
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
        <button type="submit">Send invitation</button>
      </form>
      {created?.code ? (
        <section className="panel" aria-label="Invite code">
          <p>
            Code for {created.name}, shown only once. They enter it in the station app (or scan it)
            to choose their PIN. It expires {formatLagos(created.expiresAt)}.
          </p>
          <p className="code">{created.code}</p>
          <QrCode value={created.code} label={`Invite code ${created.code}`} />
        </section>
      ) : null}
    </>
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.';
}
