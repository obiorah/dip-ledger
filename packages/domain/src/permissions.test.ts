import { describe, expect, it } from 'vitest';
import {
  assignmentProblem,
  effectiveGrant,
  isSelfApproval,
  PERMISSIONS,
  removesLastOwner,
  roleGrant,
  ROLE_KEYS,
  rolePermissions,
  stationsWithPermission,
  type RoleAssignment,
} from './permissions.js';

const A = 'station-a';
const B = 'station-b';

describe('default permissions matrix', () => {
  it('PLT-09 gives the owner every Phase 1 permission company-wide', () => {
    for (const permission of PERMISSIONS) {
      expect(roleGrant('owner', permission)).toEqual({ scope: 'company' });
    }
  });

  it('PLT-09 matches worked cells of the PRD matrix', () => {
    expect(roleGrant('station_manager', 'staff.invite')).toEqual({ scope: 'station' });
    expect(roleGrant('station_manager', 'station.setup')).toEqual({
      scope: 'station',
      qualifier: 'view_only',
    });
    expect(roleGrant('pump_attendant', 'shift.close')).toEqual({
      scope: 'own',
      qualifier: 'own_nozzles',
    });
    expect(roleGrant('mart_cashier', 'mart.void')).toEqual({
      scope: 'own',
      qualifier: 'request_only',
    });
    expect(roleGrant('accountant', 'expense.approve')).toEqual({
      scope: 'company',
      qualifier: 'within_limit',
    });
    expect(roleGrant('storekeeper', 'reports.station.view')).toEqual({
      scope: 'station',
      qualifier: 'stock_only',
    });
    expect(roleGrant('station_manager', 'price.set')).toBeUndefined();
    expect(roleGrant('accountant', 'shift.variance.approve.tier2')).toBeUndefined();
  });

  it('DEV-09 grants sync.attention.view to the owner company-wide and the station manager at own stations only', () => {
    expect(roleGrant('owner', 'sync.attention.view')).toEqual({ scope: 'company' });
    expect(roleGrant('station_manager', 'sync.attention.view')).toEqual({ scope: 'station' });
    for (const role of ['pump_attendant', 'mart_cashier', 'storekeeper', 'accountant'] as const) {
      expect(roleGrant(role, 'sync.attention.view')).toBeUndefined();
    }
  });

  it.each(['sync.attention.decide', 'price.station.end', 'pump.service.set'] as const)(
    'ROLE-01 grants %s to the owner company-wide and the station manager at own stations only',
    (permission) => {
      expect(roleGrant('owner', permission)).toEqual({ scope: 'company' });
      expect(roleGrant('station_manager', permission)).toEqual({ scope: 'station' });
      for (const role of ['pump_attendant', 'mart_cashier', 'storekeeper', 'accountant'] as const) {
        expect(roleGrant(role, permission)).toBeUndefined();
      }
    },
  );

  it('PLT-09 gives every role at least one permission', () => {
    for (const role of ROLE_KEYS) expect(rolePermissions(role).length).toBeGreaterThan(0);
  });
});

describe('effective permissions', () => {
  it('ROLE-01 evaluates per station: manager at A, attendant at B', () => {
    const roles: RoleAssignment[] = [
      { role: 'station_manager', stationId: A },
      { role: 'pump_attendant', stationId: B },
    ];
    expect(effectiveGrant(roles, 'shift.variance.approve.tier1', A)).toEqual({
      scope: 'station',
    });
    expect(effectiveGrant(roles, 'shift.variance.approve.tier1', B)).toBeNull();
    expect(effectiveGrant(roles, 'fuel.sale.record', B)).toEqual({ scope: 'own' });
    expect(effectiveGrant(roles, 'fuel.sale.record', A)).toEqual({ scope: 'station' });
    expect(effectiveGrant(roles, 'fuel.sale.record', 'station-c')).toBeNull();
  });

  it('PLT-09 needs a company-wide assignment for a company-level action', () => {
    expect(effectiveGrant([{ role: 'owner', stationId: null }], 'price.set', null)).toEqual({
      scope: 'company',
    });
    expect(
      effectiveGrant([{ role: 'station_manager', stationId: A }], 'staff.invite', null),
    ).toBeNull();
    // An accountant held at a station is capped to that station.
    const accountantAtA: RoleAssignment[] = [{ role: 'accountant', stationId: A }];
    expect(effectiveGrant(accountantAtA, 'reports.company.view', null)).toBeNull();
    expect(effectiveGrant(accountantAtA, 'reports.station.view', A)).toEqual({ scope: 'station' });
    expect(effectiveGrant(accountantAtA, 'reports.station.view', B)).toBeNull();
  });

  it('PLT-09 applies a company-wide assignment at every station', () => {
    const owner: RoleAssignment[] = [{ role: 'owner', stationId: null }];
    expect(effectiveGrant(owner, 'shift.reopen', A)).toEqual({ scope: 'company' });
    expect(stationsWithPermission(owner, 'audit.log.view')).toBe('all');
  });

  it('PLT-09 prefers the wider scope, then the cell without a limit', () => {
    const roles: RoleAssignment[] = [
      { role: 'station_manager', stationId: A },
      { role: 'accountant', stationId: null },
    ];
    expect(effectiveGrant(roles, 'stock.adjustment.approve', A)).toEqual({ scope: 'company' });
    expect(effectiveGrant(roles, 'expense.approve', A)).toEqual({
      scope: 'company',
      qualifier: 'within_limit',
    });
  });

  it('PLT-09 lists the stations where a user holds a permission', () => {
    const roles: RoleAssignment[] = [
      { role: 'station_manager', stationId: A },
      { role: 'pump_attendant', stationId: B },
    ];
    expect(stationsWithPermission(roles, 'audit.log.view')).toEqual([A]);
    expect(stationsWithPermission([], 'audit.log.view')).toEqual([]);
  });

  it('PLT-09 keeps each role to the scope the PRD gives it', () => {
    expect(assignmentProblem({ role: 'owner', stationId: A })).toMatch(/company-wide/);
    expect(assignmentProblem({ role: 'pump_attendant', stationId: null })).toMatch(/per station/);
    expect(assignmentProblem({ role: 'accountant', stationId: null })).toBeNull();
    expect(assignmentProblem({ role: 'accountant', stationId: A })).toBeNull();
  });
});

describe('approval and owner rules', () => {
  it('ROLE-03 blocks approving what you raised or are the subject of', () => {
    expect(isSelfApproval({ approverUserId: 'u1', raisedByUserId: 'u1' })).toBe(true);
    expect(
      isSelfApproval({ approverUserId: 'u1', raisedByUserId: 'u2', subjectUserIds: ['u1'] }),
    ).toBe(true);
    expect(
      isSelfApproval({ approverUserId: 'u3', raisedByUserId: 'u2', subjectUserIds: ['u1'] }),
    ).toBe(false);
  });

  it('ROLE-04 detects removing the last owner', () => {
    expect(removesLastOwner(['m1'], 'm1')).toBe(true);
    expect(removesLastOwner(['m1', 'm2'], 'm1')).toBe(false);
    expect(removesLastOwner(['m1'], 'm2')).toBe(false);
  });
});
