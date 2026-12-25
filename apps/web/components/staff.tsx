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
import type { Question } from './Confirm';
import { Chip, DataTable, type Column } from './ui';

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
  const columns: Column<StaffMember>[] = [
    { label: 'Name', title: true, cell: (person) => person.name },
    { label: 'Staff no.', cell: (person) => person.staffNumber ?? '' },
    { label: 'Email', cell: (person) => person.email ?? '' },
    {
      label: 'Roles',
      cell: (person) => person.roles.map((role) => roleLabel(role, stationName)).join(', '),
    },
    {
      label: 'Status',
      cell: (person) =>
        person.deactivatedAt ? (
          <Chip tone="plain">Deactivated {formatLagos(person.deactivatedAt)}</Chip>
        ) : (
          'Active'
        ),
    },
    {
      label: 'Manage',
      action: true,
      cell: (person) => (
        <button
          type="button"
          className="btn alt"
          aria-label={`Manage ${person.name}`}
          aria-expanded={person.membershipId === selectedId}
          onClick={() => onSelect(person.membershipId)}
        >
          Manage
        </button>
      ),
    },
  ];
  return (
    <DataTable
      columns={columns}
      rows={staff}
      rowKey={(person) => person.membershipId}
      selected={(person) => person.membershipId === selectedId}
      caption="Staff"
      empty="No staff yet."
    />
  );
}

const STATUS_NAMES: Record<Invitation['status'], string> = {
  pending: 'Pending',
  accepted: 'Accepted',
  revoked: 'Revoked',
  expired: 'Expired',
};

/** PLT-04: revoking an invitation asks first; the code or link stops working. */
export function revokeInvitationQuestion(name: string): Question {
  return {
    text: `Revoke the invitation for ${name}? Its code or link stops working.`,
    yes: 'Revoke',
  };
}

/** PLT-10: deactivating someone asks first, with today's words. */
export function deactivatePersonQuestion(name: string): Question {
  return { text: `Deactivate ${name}? They are signed out everywhere now.`, yes: 'Deactivate' };
}

export function InvitationTable({
  invitations,
  stationName,
  onRevoke,
}: {
  invitations: Invitation[];
  stationName: (id: string | null) => string;
  onRevoke: (invitation: Invitation) => void;
}) {
  const columns: Column<Invitation>[] = [
    { label: 'Name', title: true, cell: (invitation) => invitation.name },
    { label: 'Sent by', cell: (invitation) => invitation.email ?? 'Code' },
    {
      label: 'Roles',
      cell: (invitation) => invitation.roles.map((role) => roleLabel(role, stationName)).join(', '),
    },
    {
      label: 'Status',
      cell: (invitation) =>
        invitation.status === 'pending' ? (
          <Chip tone="wait">{STATUS_NAMES.pending}</Chip>
        ) : (
          STATUS_NAMES[invitation.status]
        ),
    },
    { label: 'Expires', cell: (invitation) => formatLagos(invitation.expiresAt) },
    {
      label: 'Revoke',
      action: true,
      cell: (invitation) =>
        invitation.status === 'pending' ? (
          <button
            type="button"
            className="btn alt danger-text"
            aria-label={`Revoke the invitation for ${invitation.name}`}
            onClick={() => onRevoke(invitation)}
          >
            Revoke
          </button>
        ) : null,
    },
  ];
  return (
    <DataTable
      columns={columns}
      rows={invitations}
      rowKey={(invitation) => invitation.id}
      caption="Invitations"
      empty="No invitations."
    />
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
      <form onSubmit={onSubmit} className="form-row">
        <input
          className="field grow"
          aria-label="Reason"
          placeholder="Reason (optional)"
          maxLength={500}
          value={reason}
          onChange={(event) => onReason(event.target.value)}
        />
        <button type="submit" className={inactive ? 'btn' : 'btn danger'}>
          {inactive ? 'Reactivate' : 'Deactivate'}
        </button>
      </form>
    </>
  );
}
