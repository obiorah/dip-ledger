// PLT-08: which business the back office is working in. Pure, so it is tested without a browser.
import type { Permission } from '@dip-ledger/domain';
import type { Business, Me } from './api';

export type TenantStep =
  /** A business is active: show the back office. */
  | { kind: 'ready'; business: Business }
  /** No business is active and there is exactly one: activate it without asking. */
  | { kind: 'activate'; tenantId: string }
  /** No business is active and there are several: ask which one. */
  | { kind: 'choose'; businesses: Business[] }
  /** Signed in, but a member of no business (every membership deactivated). */
  | { kind: 'none' };

/**
 * What to do with the signed-in user's session. The API clears the active business when a switch is
 * refused (fail safe), and a membership can be deactivated while signed in, so "no active business"
 * and "an active business that is no longer in the list" both lead back to choosing.
 */
export function tenantStep(me: Me): TenantStep {
  const active = me.businesses.find((business) => business.id === me.activeTenantId);
  if (active) return { kind: 'ready', business: active };
  if (me.businesses.length === 0) return { kind: 'none' };
  const [only] = me.businesses;
  if (me.businesses.length === 1 && only) return { kind: 'activate', tenantId: only.id };
  return { kind: 'choose', businesses: me.businesses };
}

/** ROLE-06: show an action only to someone who holds its permission somewhere. The API still checks. */
export function can(me: Me | null, permission: Permission, stationId?: string | null): boolean {
  const where = me?.permissions[permission];
  if (!where) return false;
  if (where === 'all' || stationId === undefined) return true;
  return stationId !== null && where.includes(stationId);
}

/** The back office's pages, each shown only with the permission it needs. */
export const PAGES: readonly { href: string; label: string; permission: Permission }[] = [
  // SHF-11, SHF-12: cash differences waiting for someone to accept them.
  { href: '/shifts', label: 'Shifts', permission: 'shift.variance.approve.tier1' },
  // SHF-13, SHF-15: what each shift sold and how it was paid, and the card terminals.
  { href: '/shift-reports', label: 'Shift reports', permission: 'reports.station.view' },
  // SET-01 to SET-14: station managers look; the API says what each person may change.
  { href: '/stations', label: 'Stations', permission: 'station.setup' },
  { href: '/products', label: 'Products', permission: 'station.setup' },
  { href: '/prices', label: 'Prices', permission: 'station.setup' },
  { href: '/staff', label: 'Staff', permission: 'staff.edit' },
  { href: '/devices', label: 'Devices', permission: 'device.register' },
  // DEV-09 (CTO decision, 18 Dec 2026): uploads the server held or refused.
  { href: '/attention', label: 'Needs attention', permission: 'sync.attention.view' },
  { href: '/audit', label: 'Audit log', permission: 'audit.log.view' },
];
