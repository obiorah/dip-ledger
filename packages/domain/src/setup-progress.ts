// ONB-03, ONB-04: the steps a new business sets itself up in, and when each is done. Progress comes from
// the records that exist, never from a tick someone stored, so archiving the last tank opens its step again.

export const SETUP_STEPS = [
  'business',
  'stations',
  'tanks',
  'pumps',
  'prices',
  'catalogue',
  'staff',
  'devices',
  'first_shift',
] as const;
export type SetupStepKey = (typeof SETUP_STEPS)[number];

/** What exists now. Archived records and revoked devices are left out. */
export interface SetupFacts {
  business: { address: string | null; rcNumber: string | null; tin: string | null };
  /** Stations the owner said they have at sign-up, or null. */
  plannedStations: number | null;
  stations: readonly {
    tanks: readonly { productId: string; hasChart: boolean }[];
    /** Pumps in use with at least one nozzle in use. */
    pumps: number;
    /** Fuel products with a price in force here: the station's own or the company's. */
    pricedProductIds: readonly string[];
  }[];
  martItems: number;
  /** People other than the one who signed up, with invitations still waiting. */
  otherStaff: number;
  devices: number;
  closedShifts: number;
}

export interface SetupStep {
  key: SetupStepKey;
  done: boolean;
  dismissed: boolean;
  /** What is still missing, in a few words; null when done. */
  missing: string | null;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function missingIn(facts: SetupFacts): Record<SetupStepKey, string | null> {
  const { business, stations } = facts;
  const blanks = [
    business.rcNumber ? null : 'RC number',
    business.tin ? null : 'TIN',
    business.address ? null : 'address',
  ].filter((each) => each !== null);
  const withoutTank = stations.filter((station) => station.tanks.length === 0).length;
  const withoutChart = stations
    .flatMap((station) => station.tanks)
    .filter((tank) => !tank.hasChart).length;
  const withoutPump = stations.filter((station) => station.pumps === 0).length;
  const sold = stations.flatMap((station) =>
    [...new Set(station.tanks.map((tank) => tank.productId))].map((id) =>
      station.pricedProductIds.includes(id),
    ),
  );
  const unpriced = sold.filter((priced) => !priced).length;
  const planned = facts.plannedStations ?? 1;
  const none = 'No station yet';
  return {
    business: blanks.length > 0 ? `Missing: ${blanks.join(', ')}` : null,
    stations:
      stations.length === 0
        ? none
        : stations.length < planned
          ? `${stations.length} of ${planned} stations added`
          : null,
    tanks:
      stations.length === 0
        ? none
        : withoutTank > 0
          ? `${count(withoutTank, 'station')} without a tank`
          : withoutChart > 0
            ? `${count(withoutChart, 'tank')} without a dip chart`
            : null,
    pumps:
      stations.length === 0
        ? none
        : withoutPump > 0
          ? `${count(withoutPump, 'station')} without a pump`
          : null,
    prices:
      sold.length === 0
        ? 'Add a tank first, then its fuel price'
        : unpriced > 0
          ? `${count(unpriced, 'fuel price')} missing`
          : null,
    catalogue: facts.martItems === 0 ? 'No mart item yet' : null,
    staff: facts.otherStaff === 0 ? 'Nobody invited yet' : null,
    devices: facts.devices === 0 ? 'No phone registered yet' : null,
    first_shift: facts.closedShifts === 0 ? 'No shift closed yet' : null,
  };
}

export function setupProgress(
  facts: SetupFacts,
  dismissed: ReadonlySet<SetupStepKey>,
): SetupStep[] {
  const missing = missingIn(facts);
  return SETUP_STEPS.map((key) => ({
    key,
    done: missing[key] === null,
    dismissed: dismissed.has(key),
    missing: missing[key],
  }));
}

/** ONB-04: the checklist shows until every step is done or dismissed. */
export const setupOpen = (steps: readonly SetupStep[]): boolean =>
  steps.some((step) => !step.done && !step.dismissed);

/** What GET /setup/progress answers. */
export interface SetupProgress {
  open: boolean;
  /** videoUrl: a setting of the platform, null (and so hidden) until there is a video. */
  steps: (SetupStep & { videoUrl: string | null })[];
}

/**
 * ONB-04: the guide videos, from the setting SETUP_GUIDE_VIDEOS: `step=https://…` pairs with spaces between
 * them. Anything else in it is left out, so a typing error hides one link and breaks nothing.
 */
export function guideVideos(setting: string | undefined): ReadonlyMap<SetupStepKey, string> {
  const videos = new Map<SetupStepKey, string>();
  for (const pair of (setting ?? '').split(/\s+/)) {
    const at = pair.indexOf('=');
    const key = SETUP_STEPS.find((step) => step === pair.slice(0, at));
    const url = pair.slice(at + 1);
    if (key && url.startsWith('https://')) videos.set(key, url);
  }
  return videos;
}
