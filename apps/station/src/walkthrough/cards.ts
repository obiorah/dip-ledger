import type { ComponentProps } from 'react';
import type { MaterialCommunityIcons } from '@expo/vector-icons';
import type { Permission } from '@dip-ledger/domain';
import { t, type StringKey } from '../i18n';
import { inPlan } from '../sync/from-dip-ledger';
import type { RecordingMode } from '../sync/shifts';

// ONB-07: what a first-time person is shown: three of their main tasks, then how their work is kept.
// The phone knows a person's permissions, not the name of their role, so the tasks come from those: nobody
// is shown what they may not do.

export const WALKTHROUGH_SCREENS = 4;

export interface WalkthroughCard {
  key: string;
  icon: ComponentProps<typeof MaterialCommunityIcons>['name'];
  title: string;
  text: string;
}

const card = (
  key: string,
  icon: WalkthroughCard['icon'],
  params: Readonly<Record<string, string>> = {},
): WalkthroughCard => ({
  key,
  icon,
  title: t(`tour.${key}.title` as StringKey),
  text: t(`tour.${key}.text` as StringKey, params),
});

/** The word of a button that also shows a figure: "Charge ₦{amount}" is "Charge". */
const word = (key: StringKey) => t(key).split(' ₦')[0]!;

export function walkthroughCards(
  permissions: readonly string[],
  recordingMode: RecordingMode | null,
  /** BIL-08: what the plan lacks is not explained either. */
  features: Readonly<Record<string, boolean>> = {},
): WalkthroughCard[] {
  const may = (...needed: Permission[]) => needed.every((each) => permissions.includes(each));
  const fuel = inPlan(features, 'forecourt.shifts');
  const shop = inPlan(features, 'mart.pos');
  const when = (allowed: boolean, ...cards: WalkthroughCard[]) => (allowed ? cards : []);

  const manages = [
    card('glance', 'view-dashboard-outline', {
      today: t('home.today'),
      shifts: t('home.openShifts'),
    }),
    card('decide', 'cash-check', { needs: t('home.needsYou'), review: t('home.review') }),
  ];
  const tanks = when(
    fuel && may('tank.dip.record', 'delivery.receive'),
    card('tanks', 'tanker-truck', {
      more: t('home.more'),
      dips: t('wet.home'),
      delivery: t('wet.delivery.home'),
    }),
  );
  const pumps = [
    ...when(
      fuel && may('shift.open'),
      card('openShift', 'play-circle-outline', { open: t('shifts.open') }),
    ),
    // SHF-02: a station that records only totals has no Sell.
    ...when(
      fuel && may('fuel.sale.record'),
      recordingMode === 'totals'
        ? card('readings', 'gauge')
        : card('sell', 'gas-station-outline', { sell: t('home.sell') }),
    ),
    ...when(
      fuel && may('shift.close'),
      card('closeShift', 'cash-multiple', { close: t('home.closeShift') }),
    ),
  ];
  const till = [
    ...when(
      shop && may('till.open'),
      card('openTill', 'cash-register', { till: t('till.bar'), open: t('till.open.button') }),
    ),
    ...when(
      shop && may('mart.sale.record'),
      card('charge', 'barcode-scan', {
        charge: word('till.charge'),
        finish: t('till.pay.finish'),
      }),
    ),
    ...when(
      shop && may('till.close'),
      card('closeTill', 'cash-multiple', { close: t('till.close.button') }),
    ),
  ];
  const store = [
    ...tanks,
    ...when(
      shop && may('goods.receive'),
      card('goods', 'package-variant-closed', { receive: t('stock.receive.home') }),
    ),
    ...when(
      shop && may('stock.count'),
      card('count', 'clipboard-list-outline', { count: t('stock.count.home') }),
    ),
  ];
  const everyone = [
    ...when(
      (fuel || shop) && may('expense.request'),
      card('expenses', 'receipt', { expenses: t('expense.home') }),
    ),
    card('alerts', 'bell-outline', { alerts: t('home.alerts') }),
    card('home', 'home-outline'),
  ];

  // Who manages the station holds every permission below too; theirs is the station, not one pump.
  const jobs = may('shift.variance.approve.tier1')
    ? [[...manages, ...tanks]]
    : [pumps, till, store];
  const tasks = WALKTHROUGH_SCREENS - 1;
  const chosen = inTurns(jobs, tasks);
  return [
    ...chosen,
    ...everyone.slice(0, tasks - chosen.length),
    card('safe', 'shield-check-outline'),
  ];
}

/** Someone with two jobs (a pump and a till) sees the first tasks of both, each job's kept together. */
function inTurns(jobs: readonly WalkthroughCard[][], most: number): WalkthroughCard[] {
  const taken = jobs.map(() => 0);
  for (let left = most, moved = true; left > 0 && moved;) {
    moved = false;
    jobs.forEach((job, at) => {
      if (left > 0 && taken[at]! < job.length) {
        taken[at]!++;
        left--;
        moved = true;
      }
    });
  }
  return jobs.flatMap((job, at) => job.slice(0, taken[at]));
}
