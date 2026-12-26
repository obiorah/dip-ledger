import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { ComponentProps } from 'react';
import { t } from './i18n';
import type { BarItem } from './ui';

type Icon = ComponentProps<typeof MaterialCommunityIcons>['name'];

export type BarKey = 'home' | 'sell' | 'shifts' | 'reports' | 'alerts';

const draw = (name: Icon) => (color: string) => (
  <MaterialCommunityIcons name={name} size={24} color={color} />
);

/**
 * NFR-16 (station redesign, bottom bar): each item keeps today's condition. An attendant with a shift that
 * rings up sales: Home, Sell, Shifts, Alerts; without one: Home, Shifts, Alerts. A manager: Home, Shifts,
 * Reports, Alerts, and Sell too with a selling shift of their own. Without `shift.open`: Home, Alerts.
 */
export function barItems({
  synced,
  sells,
  tills = false,
  onTill,
  mayShifts,
  mayReports,
  deciding,
  unread,
  go,
}: {
  /** The device's local copy is ready: everything but Home needs it, as the tiles did. */
  synced: boolean;
  /** SHF-02: this person has an open shift that records every sale. */
  sells: boolean;
  /** POS-01: `mart.sale.record`, a cashier's (or manager's) Till. */
  tills?: boolean;
  onTill?: () => void;
  /** `shift.open` */
  mayShifts: boolean;
  /** SHF-15: sees every shift's report. */
  mayReports: boolean;
  /** Differences waiting for this person's decision, shown on Shifts. */
  deciding: number;
  /** NOT-01: new notifications. */
  unread: number;
  go: (key: BarKey) => void;
}): BarItem[] {
  const items: BarItem[] = [
    { key: 'home', title: t('bar.home'), icon: draw('home-outline'), onPress: () => go('home') },
  ];
  if (!synced) return items;
  if (sells)
    items.push({
      key: 'sell',
      title: t('home.sell'),
      icon: draw('gas-station-outline'),
      onPress: () => go('sell'),
    });
  if (tills)
    items.push({
      key: 'till',
      title: t('till.bar'),
      icon: draw('cash-register'),
      onPress: () => onTill?.(),
    });
  if (mayShifts)
    items.push({
      key: 'shifts',
      title: t('home.shifts'),
      icon: draw('clipboard-text-outline'),
      count: deciding,
      onPress: () => go('shifts'),
    });
  if (mayReports)
    items.push({
      key: 'reports',
      title: t('bar.reports'),
      label: t('home.reports'),
      icon: draw('file-document-outline'),
      onPress: () => go('reports'),
    });
  items.push({
    key: 'alerts',
    title: t('home.alerts'),
    label: unread ? t('home.alertsNew', { count: unread }) : t('home.alerts'),
    icon: draw('bell-outline'),
    count: unread,
    onPress: () => go('alerts'),
  });
  return items;
}
