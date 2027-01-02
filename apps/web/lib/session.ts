// PLT-08: which business the back office is working in. Pure, so it is tested without a browser.
import { mayOpenReport, ROLE_NAMES, type FeatureKey, type Permission } from '@dip-ledger/domain';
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
  // ONB-05: sample data is opened by its button, never in place of the business.
  const real = me.businesses.filter((business) => !business.sampleOf);
  const [only] = real;
  if (real.length === 1 && only) return { kind: 'activate', tenantId: only.id };
  return { kind: 'choose', businesses: me.businesses };
}

/** ROLE-06: show an action only to someone who holds its permission somewhere. The API still checks. */
export function can(me: Me | null, permission: Permission, stationId?: string | null): boolean {
  const where = me?.permissions[permission];
  if (!where) return false;
  if (where === 'all' || stationId === undefined) return true;
  return stationId !== null && where.includes(stationId);
}

/** ONB-05: the sample that is open, or undefined in a real business. */
export function activeSample(me: Me): Business | undefined {
  return me.businesses.find((one) => one.id === me.activeTenantId && one.sampleOf);
}

const ANY_FEATURE = ['forecourt.shifts', 'mart.pos'] as const;

/** BIL-08, ONB-05: the plan's features a page belongs to; any one of them is enough, as on the API. */
export const PAGE_FEATURES: Readonly<Record<string, readonly FeatureKey[]>> = {
  '/shifts': ['forecourt.shifts'],
  '/shift-reports': ['forecourt.shifts'],
  '/tanks': ['forecourt.shifts'],
  '/deliveries': ['forecourt.shifts'],
  '/mart': ['mart.pos'],
  '/stock': ['mart.pos'],
  '/expenses': ANY_FEATURE,
  '/bank': ANY_FEATURE,
  '/reports': ANY_FEATURE,
};

/** What the plan gives of some features. */
export interface PlanFeatures {
  features: Record<string, boolean>;
  /** BR-SUB-09: features the plan lost whose records can still be looked at and exported. */
  viewOnly?: string[];
}
export type FeatureAccess = 'all' | 'view' | 'none';

/** BIL-08, BR-SUB-09. Without a plan to read (null) everything shows: the API checks each request anyway. */
export function featureAccess(
  plan: PlanFeatures | null,
  needs: readonly FeatureKey[] | undefined,
): FeatureAccess {
  if (!plan || !needs || needs.some((key) => plan.features[key])) return 'all';
  return needs.some((key) => plan.viewOnly?.includes(key)) ? 'view' : 'none';
}

export type MenuGroup = 'operations' | 'setup' | 'people' | 'records';
export type IconName =
  | 'home'
  | 'clock'
  | 'pump'
  | 'drop'
  | 'tag'
  | 'people'
  | 'phone'
  | 'doc'
  | 'list'
  | 'sync'
  | 'cog'
  | 'bell'
  | 'menu'
  | 'close'
  | 'cash'
  | 'gauge'
  | 'card'
  | 'basket'
  | 'tank'
  | 'truck'
  | 'box'
  | 'chart';

export interface Page {
  href: string;
  label: string;
  permission: Permission;
  group: MenuGroup;
  icon: IconName;
  /** About money: not for a storekeeper, whose `reports.station.view` is for stock only. */
  cash?: true;
}

/** The back office's pages, each shown only with the permission it needs, grouped in the menu by `group`. */
export const PAGES: readonly Page[] = [
  // SHF-11, SHF-12: cash differences waiting for someone to accept them.
  {
    href: '/shifts',
    label: 'Shifts',
    permission: 'shift.variance.approve.tier1',
    group: 'operations',
    icon: 'clock',
  },
  // WET-07 to WET-09, WET-12: each tank's day, its 30-day trend and the tolerances. Litres only.
  {
    href: '/tanks',
    label: 'Tanks',
    permission: 'reports.station.view',
    group: 'operations',
    icon: 'tank',
  },
  // WET-03 to WET-06, WET-11: deliveries against their waybills, claims and costs.
  {
    href: '/deliveries',
    label: 'Deliveries',
    permission: 'reports.station.view',
    group: 'operations',
    icon: 'truck',
  },
  // RPT-14 (P1.7): the reports the person may open, with Excel and PDF. Each report checks its station again.
  {
    href: '/reports',
    label: 'Reports',
    permission: 'reports.station.view',
    group: 'records',
    icon: 'chart',
  },
  // SHF-13, SHF-15: what each shift sold and how it was paid, and the card terminals.
  {
    href: '/shift-reports',
    label: 'Shift reports',
    permission: 'reports.station.view',
    group: 'records',
    icon: 'doc',
  },
  // SET-01 to SET-14: station managers look; the API says what each person may change.
  {
    href: '/stations',
    label: 'Stations',
    permission: 'station.setup',
    group: 'setup',
    icon: 'pump',
  },
  {
    href: '/products',
    label: 'Products',
    permission: 'station.setup',
    group: 'setup',
    icon: 'drop',
  },
  { href: '/prices', label: 'Prices', permission: 'station.setup', group: 'setup', icon: 'tag' },
  { href: '/staff', label: 'Staff', permission: 'staff.edit', group: 'people', icon: 'people' },
  {
    href: '/devices',
    label: 'Devices',
    permission: 'device.register',
    group: 'people',
    icon: 'phone',
  },
  // DEV-09 (CTO decision, 18 Dec 2026): uploads the server held or refused.
  {
    href: '/attention',
    label: 'Needs attention',
    permission: 'sync.attention.view',
    group: 'operations',
    icon: 'sync',
  },
  {
    href: '/audit',
    label: 'Audit log',
    permission: 'audit.log.view',
    group: 'records',
    icon: 'list',
  },
  // POS-02, POS-06, POS-11: the mart's tills, quick keys and till limits.
  {
    href: '/mart',
    label: 'Mart',
    permission: 'reports.station.view',
    group: 'operations',
    icon: 'basket',
    cash: true,
  },
  // INV-02, INV-11: purchase orders and suppliers; later receipts, counts and valuation (P1.6).
  {
    href: '/stock',
    label: 'Shop stock',
    permission: 'purchase.order.create',
    group: 'operations',
    icon: 'box',
  },
  // EXP1-01, EXP1-02, EXP1-05: the stations' expenses, their totals, categories and limits.
  {
    href: '/expenses',
    label: 'Expenses',
    permission: 'expense.request',
    group: 'operations',
    icon: 'cash',
  },
  // RPT-09 (P1.7): the cash taken to the bank, and for owners and accountants the bank's statements.
  {
    href: '/bank',
    label: 'Bank',
    permission: 'reports.station.view',
    group: 'operations',
    icon: 'card',
    cash: true,
  },
  // BIL-14: the business's own plan, its bills and invoices.
  {
    href: '/billing',
    label: 'Plan and billing',
    permission: 'subscription.manage',
    group: 'setup',
    icon: 'card',
  },
];

const mayOpenPage = (me: Me, page: Page) =>
  can(me, page.permission) &&
  // ONB-05: a sample has no plan of its own.
  (page.href !== '/billing' || !activeSample(me)) &&
  (!page.cash || mayOpenReport(me.roles, 'cash', null));

/** The page at `pathname`, or the page it is inside. */
export const pageAt = (pathname: string): Page | undefined =>
  PAGES.find((page) => pathname === page.href || pathname.startsWith(`${page.href}/`));

/**
 * W150: the back-office page at `pathname` when the person lacks its permission, so the shell shows one
 * no-access state that never names the permission. The API refuses the page's data either way.
 */
export function barredPage(me: Me, pathname: string): Page | undefined {
  const page = pageAt(pathname);
  return page && !mayOpenPage(me, page) ? page : undefined;
}

const GROUP_TITLES: readonly [MenuGroup, string][] = [
  ['operations', 'Operations'],
  ['setup', 'Setup'],
  ['people', 'People'],
  ['records', 'Records'],
];

export interface MenuItem {
  href: string;
  label: string;
  icon: IconName;
  current: boolean;
  /** BR-SUB-09: the plan has the page's feature no more; its records can be looked at. */
  viewOnly?: true;
}

/** Home and Settings are for everyone signed in, so they ask for no permission. */
export const HOME = { href: '/', label: 'Home', icon: 'home' } as const;
export const SETTINGS = { href: '/settings', label: 'Settings', icon: 'cog' } as const;

/** The menu item a path belongs to: a page inside another (`/stations/{id}`) marks its parent. */
export function isCurrent(href: string, pathname: string): boolean {
  if (href === '/') return pathname === '/';
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * ROLE-06, NFR-25: the side menu. Home stands alone, then each group with the pages this person may
 * open; a group with none is left out. "Stations" reads "My station" for someone who sets up one
 * station only. BIL-08: a page whose feature the plan never had is left out. The API checks every page again.
 */
export function menuFor(
  me: Me,
  pathname: string,
  plan: PlanFeatures | null = null,
): { home: MenuItem; groups: { title: string; items: MenuItem[] }[] } {
  const setupAt = me.permissions['station.setup'];
  const oneStation = Array.isArray(setupAt) && setupAt.length === 1;
  const groups = GROUP_TITLES.map(([group, title]) => ({
    title,
    items: PAGES.filter((page) => page.group === group && mayOpenPage(me, page)).flatMap(
      (page): MenuItem[] => {
        const access = featureAccess(plan, PAGE_FEATURES[page.href]);
        if (access === 'none') return [];
        return [
          {
            href: page.href,
            label: page.href === '/stations' && oneStation ? 'My station' : page.label,
            icon: page.icon,
            current: isCurrent(page.href, pathname),
            ...(access === 'view' ? { viewOnly: true } : {}),
          },
        ];
      },
    ),
  })).filter((group) => group.items.length > 0);
  return { home: { ...HOME, current: isCurrent('/', pathname) }, groups };
}

/** The line under the business name: the station, or "All 4 stations". */
export function scopeText(stations: readonly { name: string }[]): string {
  const [only] = stations;
  if (stations.length === 1 && only) return only.name;
  if (stations.length === 0) return 'No station yet';
  return `All ${stations.length} stations`;
}

/** The roles the person holds, by name, for the foot of the menu and the Settings page. */
export function roleText(me: Me): string {
  return [...new Set(me.roles.map((role) => ROLE_NAMES[role.role]))].join(', ');
}
