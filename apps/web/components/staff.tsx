// Presentational parts of the Staff page (PLT-04 to PLT-10, ROLE-01 to ROLE-04). No data loading
// here, so they render in tests without a browser.
import {
  ROLE_ASSIGNABLE_TO,
  ROLE_KEYS,
  ROLE_NAMES,
  type RoleAssignment,
  type RoleKey,
} from '@dip-ledger/domain';
import type { FormEvent } from 'react';
import type { Invitation, StaffMember, Station } from '../lib/api';
import { formatLagos } from '../lib/time';

export function roleLabel(
  role: RoleAssignment,
  stationName: (id: string | null) => string,
): string {
  return role.stationId === null
    ? `${ROLE_NAMES[role.role]} (company-wide)`
    : `${ROLE_NAMES[role.role]} at ${stationName(role.stationId)}`;
}

/** The (role, place) choices for a picker: company-wide where the role allows it, then each station. */
export function roleChoices(stations: Station[]): { value: string; label: string }[] {
  const choices: { value: string; label: string }[] = [];
  for (const role of ROLE_KEYS) {
    if (ROLE_ASSIGNABLE_TO[role].includes('company')) {
      choices.push({ value: `${role}|`, label: `${ROLE_NAMES[role]} (company-wide)` });
    }
    if (ROLE_ASSIGNABLE_TO[role].includes('station')) {
      for (const station of stations) {
        choices.push({
          value: `${role}|${station.id}`,
          label: `${ROLE_NAMES[role]} at ${station.name}`,
        });
      }
    }
  }
  return choices;
}

/** Reads a roleChoices value back into an assignment. */
export function parseRoleChoice(value: string): RoleAssignment | null {
  const [role, stationId] = value.split('|');
  if (!role || !(ROLE_KEYS as readonly string[]).includes(role)) return null;
  return { role: role as RoleKey, stationId: stationId ? stationId : null };
}

export function StaffTable({
  staff,
  stationName,
  selectedId,
  onSelect,
}: {
  staff: StaffMember[];
  stationName: (id: string | null) => string;
  selectedId: string | null;
  onSelect: (membershipId: string) => void;
}) {
  if (staff.length === 0) return <p>No staff yet.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>Name</th>
          <th>Staff no.</th>
          <th>Email</th>
          <th>Roles</th>
          <th>Status</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {staff.map((person) => (
          <tr
            key={person.membershipId}
            className={person.membershipId === selectedId ? 'selected' : undefined}
          >
            <td>{person.name}</td>
            <td>{person.staffNumber ?? ''}</td>
            <td>{person.email ?? ''}</td>
            <td>{person.roles.map((role) => roleLabel(role, stationName)).join(', ')}</td>
            <td>
              {person.deactivatedAt ? `Deactivated ${formatLagos(person.deactivatedAt)}` : 'Active'}
            </td>
            <td>
              <button type="button" onClick={() => onSelect(person.membershipId)}>
                Manage
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const STATUS_NAMES: Record<Invitation['status'], string> = {
  pending: 'Pending',
  accepted: 'Accepted',
  revoked: 'Revoked',
  expired: 'Expired',
};

export function InvitationTable({
  invitations,
  stationName,
  onRevoke,
}: {
  invitations: Invitation[];
  stationName: (id: string | null) => string;
  onRevoke: (id: string) => void;
}) {
  if (invitations.length === 0) return <p>No invitations.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>Name</th>
          <th>Sent by</th>
          <th>Roles</th>
          <th>Status</th>
          <th>Expires</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {invitations.map((invitation) => (
          <tr key={invitation.id}>
            <td>{invitation.name}</td>
            <td>{invitation.email ?? 'Code'}</td>
            <td>{invitation.roles.map((role) => roleLabel(role, stationName)).join(', ')}</td>
            <td>{STATUS_NAMES[invitation.status]}</td>
            <td>{formatLagos(invitation.expiresAt)}</td>
            <td>
              {invitation.status === 'pending' ? (
                <button type="button" onClick={() => onRevoke(invitation.id)}>
                  Revoke
                </button>
              ) : null}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * PLT-10: deactivate an active person, or reactivate a deactivated one (reactivated, not
 * re-invited: CTO decision, 17 Dec 2026). Either takes an optional reason for the audit log.
 */
export function StatusForm({
  inactive,
  reason,
  onReason,
  onSubmit,
}: {
  inactive: boolean;
  reason: string;
  onReason: (reason: string) => void;
  onSubmit: (event: FormEvent) => void;
}) {
  return (
    <>
      <h3>{inactive ? 'Reactivate' : 'Deactivate'}</h3>
      {inactive ? (
        <p>
          They come back with the same account and roles. No new invitation is needed; they must
          choose a new PIN the next time they sign in on a station device.
        </p>
      ) : null}
      <form onSubmit={onSubmit} className="row">
        <input
          aria-label="Reason"
          placeholder="Reason (optional)"
          maxLength={500}
          value={reason}
          onChange={(event) => onReason(event.target.value)}
        />
        <button type="submit" className={inactive ? undefined : 'danger'}>
          {inactive ? 'Reactivate' : 'Deactivate'}
        </button>
      </form>
    </>
  );
}
