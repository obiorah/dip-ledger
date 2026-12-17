import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AuditEntry, Device, Invitation, StaffMember } from '../lib/api';
import { auditFilters, AuditTable, EMPTY_AUDIT_FORM } from '../components/audit';
import { BusinessChooser } from '../components/BusinessChooser';
import { DeviceTable } from '../components/devices';
import {
  InvitationTable,
  parseRoleChoice,
  roleChoices,
  roleLabel,
  StaffTable,
  StatusForm,
} from '../components/staff';

const stations = [
  { id: 's-1', name: 'Main' },
  { id: 's-2', name: 'Airport Road' },
];
const stationName = (id: string | null) =>
  id === null ? 'All stations' : (stations.find((s) => s.id === id)?.name ?? '?');
const nothing = () => undefined;

describe('staff', () => {
  const staff: StaffMember[] = [
    {
      membershipId: 'm-1',
      userId: 'u-1',
      name: 'Ada Obi',
      email: 'ada@example.com',
      staffNumber: '0001',
      deactivatedAt: null,
      roles: [{ id: 'r-1', role: 'owner', stationId: null }],
    },
    {
      membershipId: 'm-2',
      userId: 'u-2',
      name: 'Musa Bello',
      email: null,
      staffNumber: '0003',
      deactivatedAt: '2026-12-15T09:00:00Z',
      roles: [{ id: 'r-2', role: 'pump_attendant', stationId: 's-2' }],
    },
  ];

  it('ROLE-01 lists each person with their roles per station and their status', () => {
    const html = renderToStaticMarkup(
      <StaffTable staff={staff} stationName={stationName} selectedId={null} onSelect={nothing} />,
    );
    expect(html).toContain('Owner (company-wide)');
    expect(html).toContain('Pump attendant at Airport Road');
    expect(html).toContain('0003');
    expect(html).toContain('Deactivated 15 Dec 2026, 10:00');
  });

  it('PLT-10 offers Reactivate for a deactivated person and Deactivate otherwise', () => {
    const form = (inactive: boolean) =>
      renderToStaticMarkup(
        <StatusForm inactive={inactive} reason="" onReason={nothing} onSubmit={nothing} />,
      );
    expect(form(true)).toContain('>Reactivate</button>');
    expect(form(true)).toContain('No new invitation is needed');
    // CTO decision, 18 Dec 2026: a reactivated person replaces their PIN, as after PLT-06.
    expect(form(true)).toContain('they must choose a new PIN');
    expect(form(true)).not.toContain('Deactivate');
    expect(form(false)).toContain('>Deactivate</button>');
    expect(form(false)).not.toContain('Reactivate');
  });

  it('ROLE-03 offers each role only where the PRD allows it', () => {
    const labels = roleChoices(stations).map((choice) => choice.label);
    expect(labels).toContain('Owner (company-wide)');
    expect(labels).not.toContain('Owner at Main');
    expect(labels).toContain('Station manager at Main');
    expect(labels).not.toContain('Station manager (company-wide)');
    expect(labels).toContain('Accountant (company-wide)');
    expect(labels).toContain('Accountant at Airport Road');
    expect(parseRoleChoice('station_manager|s-1')).toEqual({
      role: 'station_manager',
      stationId: 's-1',
    });
    expect(parseRoleChoice('owner|')).toEqual({ role: 'owner', stationId: null });
    expect(parseRoleChoice('emperor|')).toBeNull();
    expect(roleLabel({ role: 'mart_cashier', stationId: 's-1' }, stationName)).toBe(
      'Mart cashier at Main',
    );
  });

  it('PLT-04 shows invitations, with revoke only while pending', () => {
    const invitations: Invitation[] = [
      {
        id: 'i-1',
        email: null,
        name: 'Chidi',
        roles: [{ role: 'pump_attendant', stationId: 's-1' }],
        by: 'code',
        status: 'pending',
        expiresAt: '2026-12-23T10:00:00Z',
        createdAt: '2026-12-16T10:00:00Z',
      },
      {
        id: 'i-2',
        email: 'ngozi@example.com',
        name: 'Ngozi',
        roles: [{ role: 'accountant', stationId: null }],
        by: 'email',
        status: 'accepted',
        expiresAt: '2026-12-23T10:00:00Z',
        createdAt: '2026-12-16T10:00:00Z',
      },
    ];
    const html = renderToStaticMarkup(
      <InvitationTable invitations={invitations} stationName={stationName} onRevoke={nothing} />,
    );
    expect(html).toContain('Pending');
    expect(html).toContain('Accepted');
    expect(html.match(/Revoke/g)).toHaveLength(1);
  });
});

describe('devices', () => {
  const devices: Device[] = [
    {
      id: 'd-1',
      name: 'Pump tablet',
      stationId: 's-1',
      stationName: 'Main',
      createdAt: '2026-12-16T08:00:00Z',
      revokedAt: null,
    },
    {
      id: 'd-2',
      name: 'Old phone',
      stationId: 's-2',
      stationName: 'Airport Road',
      createdAt: '2026-12-01T08:00:00Z',
      revokedAt: '2026-12-10T08:00:00Z',
    },
    {
      id: 'd-3',
      name: 'Other till',
      stationId: 's-2',
      stationName: 'Airport Road',
      createdAt: '2026-12-01T08:00:00Z',
      revokedAt: null,
    },
  ];

  it('DEV-01 lists devices with revoke only where the user may revoke and the device is active', () => {
    const html = renderToStaticMarkup(
      <DeviceTable
        devices={devices}
        mayRevoke={(device) => device.stationId === 's-1'}
        onRevoke={nothing}
      />,
    );
    expect(html).toContain('Pump tablet');
    expect(html).toContain('Revoked 10 Dec 2026, 09:00');
    expect(html.match(/>Revoke</g)).toHaveLength(1);
  });
});

describe('audit log', () => {
  it('PLT-13 turns the form into filters, with whole Lagos days', () => {
    expect(
      auditFilters({
        ...EMPTY_AUDIT_FORM,
        fromDay: '2026-12-01',
        toDay: '2026-12-16',
        action: 'device.revoke',
      }),
    ).toEqual({
      from: '2026-12-01T00:00:00+01:00',
      to: '2026-12-17T00:00:00+01:00',
      userId: undefined,
      stationId: undefined,
      action: 'device.revoke',
      entityType: undefined,
      entityId: undefined,
    });
  });

  it('PLT-13 shows who did what, where and when, with before and after', () => {
    const entries: AuditEntry[] = [
      {
        seq: '7',
        serverAt: '2026-12-16T09:15:00Z',
        deviceAt: null,
        userId: 'u-1',
        deviceId: null,
        stationId: 's-1',
        action: 'staff.pin_reset',
        entityType: 'membership',
        entityId: '0d5c8a1e-aaaa-4bbb-8ccc-123456789abc',
        before: null,
        after: { mustChangePin: true },
        reason: 'Forgot PIN',
      },
    ];
    const html = renderToStaticMarkup(
      <AuditTable entries={entries} userName={() => 'Ada Obi'} stationName={stationName} />,
    );
    expect(html).toContain('16 Dec 2026, 10:15');
    expect(html).toContain('Ada Obi');
    expect(html).toContain('Main');
    expect(html).toContain('staff.pin_reset');
    expect(html).toContain('membership 0d5c8a1e');
    expect(html).toContain('{&quot;mustChangePin&quot;:true}');
    expect(html).toContain('Forgot PIN');
  });
});

describe('business chooser', () => {
  it('PLT-08 lists the businesses to choose from and says why it is asking', () => {
    const html = renderToStaticMarkup(
      <BusinessChooser
        businesses={[
          { id: 't-1', name: 'Kano Fuels', logo: null },
          { id: 't-2', name: 'Ibadan Oil', logo: null },
        ]}
        message="You can no longer open that business. Choose another."
        onChoose={nothing}
      />,
    );
    expect(html).toContain('Kano Fuels');
    expect(html).toContain('Ibadan Oil');
    expect(html).toContain('You can no longer open that business');
  });
});
