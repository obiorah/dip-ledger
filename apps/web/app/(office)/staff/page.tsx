'use client';

import { PageHead } from '../../../components/PageHead';
import { useCallback, useState, type FormEvent } from 'react';
import { isValidPin } from '@dip-ledger/domain';
import type { CreatedInvitation, Device, StaffMember, Station } from '../../../lib/api';
import { can } from '../../../lib/session';
import { formatLagos } from '../../../lib/time';
import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import { useConfirm } from '../../../components/Confirm';
import { QrCode } from '../../../components/QrCode';
import {
  deactivatePersonQuestion,
  InvitationTable,
  parseRoleChoice,
  revokeInvitationQuestion,
  roleChoices,
  roleLabel,
  StaffTable,
  StatusForm,
} from '../../../components/staff';
import { Card, Chip, LoadError, Loading } from '../../../components/ui';
import { Outcome, useData, type Act } from '../../../components/useData';

/** PLT-04 to PLT-10, ROLE-01 to ROLE-04: staff, their roles and PINs, and invitations. */
export default function StaffPage() {
  const { me, stations, stationName } = useOffice();
  const mayInvite = can(me, 'staff.invite');
  const mayRegister = can(me, 'device.register');
  const fetchAll = useCallback(async () => {
    const [staff, invitations, devices] = await Promise.all([
      api.staff(),
      mayInvite ? api.invitations() : Promise.resolve([]),
      mayRegister ? api.devices() : Promise.resolve([]),
    ]);
    return { staff, invitations, devices: devices.filter((device) => device.revokedAt === null) };
  }, [mayInvite, mayRegister]);
  const { data, act, message, loadFailed, reload } = useData(fetchAll);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [ask, dialog] = useConfirm();

  const selected = data?.staff.find((person) => person.membershipId === selectedId) ?? null;

  return (
    <>
      <PageHead title="Staff" />
      {loadFailed ? null : <Outcome message={message} />}
      {dialog}
      <div className="cards">
        {selected ? (
          <ManagePerson
            key={selected.membershipId}
            person={selected}
            devices={data?.devices ?? []}
            act={act}
            ask={ask}
            onClose={() => setSelectedId(null)}
          />
        ) : null}
        <Card title="Staff">
          {data ? (
            <StaffTable
              staff={data.staff}
              stationName={stationName}
              selectedId={selectedId}
              onSelect={setSelectedId}
            />
          ) : loadFailed ? (
            <LoadError onRetry={reload}>
              {message?.text ?? 'The staff list did not load.'}
            </LoadError>
          ) : (
            <Loading lines={3} label="Loading the staff" />
          )}
        </Card>

        {mayInvite ? (
          <>
            <Card title="Invite someone">
              <InviteForm act={act} stations={stations} />
            </Card>
            <Card title="Invitations">
              {data ? (
                <InvitationTable
                  invitations={data.invitations}
                  stationName={stationName}
                  onRevoke={(invitation) =>
                    void ask(revokeInvitationQuestion(invitation.name)).then(
                      (yes) =>
                        yes &&
                        act(() => api.revokeInvitation(invitation.id), 'Invitation revoked.'),
                    )
                  }
                />
              ) : loadFailed ? null : (
                <Loading lines={2} label="Loading the invitations" />
              )}
            </Card>
          </>
        ) : null}
      </div>
    </>
  );
}

function ManagePerson({
  person,
  devices: tills,
  act: run,
  ask,
  onClose,
}: {
  person: StaffMember;
  devices: Device[];
  act: Act;
  ask: ReturnType<typeof useConfirm>[0];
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
  const deactivate = async (event: FormEvent) => {
    event.preventDefault();
    if (!(await ask(deactivatePersonQuestion(person.name)))) return;
    // The same reason box serves both actions, so it is cleared once one is done.
    if (
      await run(() => api.deactivate(person.membershipId, reason), `${person.name} deactivated.`)
    ) {
      setReason('');
    }
  };
  const reactivate = (event: FormEvent) => {
    event.preventDefault();
    void run(
      () => api.reactivate(person.membershipId, reason),
      `${person.name} reactivated. They can sign in again.`,
    ).then((ok) => ok && setReason(''));
  };

  return (
    <Card
      className="change-card"
      focus
      title={
        <>
          {person.name} {person.staffNumber ? `(${person.staffNumber})` : ''}{' '}
          {inactive ? <Chip tone="plain">Deactivated</Chip> : null}
        </>
      }
      sub={
        inactive
          ? `Deactivated ${formatLagos(person.deactivatedAt)}. Their records are kept.`
          : null
      }
      actions={
        <button type="button" className="btn alt" onClick={onClose}>
          Close
        </button>
      }
    >
      <h3>Roles</h3>
      <ul className="named-list">
        {person.roles.map((role) => (
          <li key={role.id}>
            <span>{roleLabel(role, stationName)}</span>
            {!inactive ? (
              <button
                type="button"
                className="btn alt"
                aria-label={`Remove ${roleLabel(role, stationName)}`}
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
          <form onSubmit={addRole} className="form-row">
            <select
              className="field grow"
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
            <button type="submit" className="btn">
              Give role
            </button>
          </form>

          <h3>PIN</h3>
          <form onSubmit={resetPin} className="form-row">
            <input
              className="field grow"
              aria-label="Temporary PIN"
              inputMode="numeric"
              placeholder="Temporary PIN (4-6 digits)"
              value={temporaryPin}
              onChange={(event) => setTemporaryPin(event.target.value)}
            />
            <button type="submit" className="btn" disabled={!isValidPin(temporaryPin)}>
              Reset PIN
            </button>
          </form>
          {tills.length > 0 ? (
            <form onSubmit={unlock} className="form-row">
              <select
                className="field grow"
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
              <button type="submit" className="btn alt">
                Unlock
              </button>
            </form>
          ) : null}
        </>
      ) : null}
      <StatusForm
        inactive={inactive}
        reason={reason}
        onReason={setReason}
        onSubmit={inactive ? reactivate : (event) => void deactivate(event)}
      />
    </Card>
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
      <button type="submit" className="btn">
        Send invitation
      </button>
    </form>
  );
}
