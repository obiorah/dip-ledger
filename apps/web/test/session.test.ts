import { describe, expect, it } from 'vitest';
import type { Me } from '../lib/api';
import { barredPage, can, PAGES, tenantStep } from '../lib/session';
import { formatLagos, lagosDayEnd, lagosDayStart } from '../lib/time';

const kano = { id: 't-kano', name: 'Kano Fuels', logo: null };
const ibadan = { id: 't-ibadan', name: 'Ibadan Oil', logo: null };

function me(overrides: Partial<Me>): Me {
  return {
    user: { id: 'u-1', name: 'Ada', email: 'ada@example.com' },
    activeTenantId: null,
    membershipId: null,
    businesses: [kano, ibadan],
    roles: [],
    permissions: {},
    ...overrides,
  };
}

describe('PLT-08 choosing the business to work in', () => {
  it('PLT-08 opens the back office when a business is active', () => {
    expect(tenantStep(me({ activeTenantId: kano.id }))).toEqual({ kind: 'ready', business: kano });
  });

  it('PLT-08 activates the only business without asking', () => {
    expect(tenantStep(me({ businesses: [kano] }))).toEqual({ kind: 'activate', tenantId: kano.id });
  });

  it('PLT-08 asks which business when there are several and none is active', () => {
    expect(tenantStep(me({}))).toEqual({ kind: 'choose', businesses: [kano, ibadan] });
  });

  it('PLT-08 asks again after a refused switch cleared the active business', () => {
    // The API clears the active tenant when a switch is refused, so /me comes back with none.
    expect(tenantStep(me({ activeTenantId: null })).kind).toBe('choose');
  });

  it('PLT-08 asks again when the active business is no longer one of theirs', () => {
    expect(tenantStep(me({ activeTenantId: 't-gone' })).kind).toBe('choose');
  });

  it('PLT-10 says so when every membership is deactivated', () => {
    expect(tenantStep(me({ businesses: [] }))).toEqual({ kind: 'none' });
  });
});

describe('ROLE-06 showing only what the user may do', () => {
  const manager = me({
    activeTenantId: kano.id,
    permissions: {
      'staff.edit': ['s-1'],
      'device.register': ['s-1'],
      'sync.attention.view': ['s-1'],
    },
  });

  it('ROLE-06 shows a page only with its permission, the API checks again', () => {
    expect(PAGES.filter((page) => can(manager, page.permission)).map((page) => page.href)).toEqual([
      '/staff',
      '/devices',
      '/attention',
    ]);
  });

  it('DEV-09 shows Needs attention only with sync.attention.view, not device.register', () => {
    const devicesOnly = me({ permissions: { 'device.register': ['s-1'] } });
    expect(PAGES.filter((page) => can(devicesOnly, page.permission)).map((p) => p.href)).toEqual([
      '/devices',
    ]);
  });

  it('SHF-12 shows Shifts to people who can approve a variance', () => {
    const approver = me({ permissions: { 'shift.variance.approve.tier1': ['s-1'] } });
    expect(PAGES.filter((page) => can(approver, page.permission)).map((p) => p.href)).toEqual([
      '/shifts',
    ]);
  });

  it('SHF-15 shows Shift reports to people who see a station’s reports', () => {
    const accountant = me({ permissions: { 'reports.station.view': 'all' } });
    expect(PAGES.filter((page) => can(accountant, page.permission)).map((p) => p.href)).toEqual([
      '/tanks',
      '/deliveries',
      '/reports',
      '/shift-reports',
      '/mart',
      '/bank',
    ]);
  });

  it('W150 ROLE-06 bars a page opened by its address without its permission, and nothing else', () => {
    const accountant = me({ permissions: { 'reports.station.view': 'all' } });
    expect(barredPage(accountant, '/shifts')?.label).toBe('Shifts');
    expect(barredPage(accountant, '/staff')?.label).toBe('Staff');
    expect(barredPage(accountant, '/shift-reports')).toBeUndefined();
    // Home, Settings and Notifications have no permission of their own here.
    expect(barredPage(accountant, '/')).toBeUndefined();
    expect(barredPage(accountant, '/notifications')).toBeUndefined();
    expect(barredPage(manager, '/attention')).toBeUndefined();
  });

  it('ROLE-06 limits station actions to the stations where the permission is held', () => {
    expect(can(manager, 'device.register', 's-1')).toBe(true);
    expect(can(manager, 'device.register', 's-2')).toBe(false);
    expect(can(manager, 'device.register', null)).toBe(false);
    const owner = me({ permissions: { 'device.register': 'all' } });
    expect(can(owner, 'device.register', 's-2')).toBe(true);
    expect(can(null, 'staff.edit')).toBe(false);
  });
});

describe('BR-NUM times shown in Lagos', () => {
  it('BR-NUM a Lagos day starts at 00:00+01:00 and a "to" day includes all of it', () => {
    expect(lagosDayStart('2026-12-16')).toBe('2026-12-16T00:00:00+01:00');
    expect(lagosDayEnd('2026-12-31')).toBe('2027-01-01T00:00:00+01:00');
    expect(() => lagosDayStart('16/12/2026')).toThrow();
  });

  it('BR-NUM shows a UTC instant in Lagos time', () => {
    expect(formatLagos('2026-12-16T23:30:00Z')).toBe('17 Dec 2026, 12:30 am');
    expect(formatLagos(null)).toBe('');
  });
});
