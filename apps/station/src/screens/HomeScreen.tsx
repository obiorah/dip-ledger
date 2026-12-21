import type { ComponentProps, ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { touchTarget } from '@dip-ledger/ui';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import type { StaffSession } from '../api';
import { BrandMark } from '../brand';
import { FuelPriceBoard } from '../FuelPriceBoard';
import { t } from '../i18n';
import type { SyncSnapshot } from '../sync/local-sync';
import type { SyncResult } from '../sync/sync-now';
import { sellingShifts } from '../sync/shifts';
import { SyncIndicator } from '../SyncIndicator';
import { Button, Card, colors, styles } from '../ui';
import { body, heading } from '../type';

type Icon = ComponentProps<typeof MaterialCommunityIcons>['name'];

/** The first word of a name, for the greeting. */
export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

/**
 * NFR-16: the station home, top to bottom: who and where, what has to be done now (only when
 * something blocks work), the sync state, fuel prices, the work this person may do, and locking.
 */
export function HomeScreen({
  device,
  session,
  sync,
  onLock,
  onSwitchUser,
  onNeedsAttention,
  onSyncNow,
  onPumps,
  onShifts,
  onSell,
  onPumpTests,
  mayReports = false,
  onReports,
  onSettings,
  unread,
  onNotifications,
  notice,
  now,
}: {
  device: RegisteredDevice;
  session: StaffSession;
  sync: SyncSnapshot | null;
  onLock: () => void;
  onSwitchUser: () => void;
  onNeedsAttention: () => void;
  onSyncNow: () => Promise<SyncResult>;
  onPumps: () => void;
  onShifts: () => void;
  onSell: () => void;
  onPumpTests: () => void;
  /** SHF-15: the station's shift reports, for whoever sees every shift. */
  mayReports?: boolean;
  onReports?: () => void;
  onSettings?: () => void;
  /** NOT-01: how many of this person's notifications are new. */
  unread: number;
  onNotifications: () => void;
  /** What blocks work and has to be done first, such as meters at a price change. */
  notice?: ReactNode;
  now?: () => number;
}) {
  const allowed = (permission: string) => session.permissions?.includes(permission) ?? false;
  const attention = sync?.attention.length ?? 0;
  const tiles: {
    key: string;
    title: string;
    label?: string;
    icon: Icon;
    badge?: number;
    onPress: () => void;
  }[] = [];
  if (sync && allowed('shift.open'))
    tiles.push({
      key: 'shifts',
      title: t('home.shifts'),
      icon: 'clipboard-text-outline',
      onPress: onShifts,
    });
  if (sync && sellingShifts(sync.shifts, session.userId).length > 0)
    tiles.push({
      key: 'sell',
      title: t('home.sell'),
      icon: 'gas-station-outline',
      onPress: onSell,
    });
  if (allowed('pump.service.set'))
    tiles.push({ key: 'pumps', title: t('home.pumps'), icon: 'fuel', onPress: onPumps });
  if (sync && allowed('pump.test.record'))
    tiles.push({
      key: 'tests',
      title: t('home.pumpTests'),
      icon: 'beaker-outline',
      onPress: onPumpTests,
    });
  if (sync && mayReports && onReports)
    tiles.push({
      key: 'reports',
      title: t('home.reports'),
      icon: 'file-chart-outline',
      onPress: onReports,
    });
  if (sync)
    tiles.push({
      key: 'alerts',
      title: t('home.alerts'),
      label: unread ? t('home.alertsNew', { count: unread }) : t('home.alerts'),
      icon: 'bell-outline',
      badge: unread,
      onPress: onNotifications,
    });

  const doNow = Boolean(notice) || attention > 0;
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
      <View style={home.header}>
        <BrandMark size={40} />
        <View style={{ flex: 1 }}>
          <Text accessibilityRole="header" style={styles.title}>
            {t('home.hello', { name: firstName(session.name) })}
          </Text>
          <Text style={styles.note}>
            {sync?.stationName ?? device.stationName} · {device.deviceName}
          </Text>
        </View>
        {onSettings ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('home.settings')}
            onPress={onSettings}
            hitSlop={4}
            style={home.gear}
          >
            <MaterialCommunityIcons name="cog-outline" size={28} color={colors.ink} />
          </Pressable>
        ) : null}
      </View>
      <View style={styles.body}>
        {doNow ? (
          <View testID="do-now" style={{ gap: 12 }}>
            <Text accessibilityRole="header" style={home.section}>
              {t('home.doNow')}
            </Text>
            {notice}
            {attention > 0 ? (
              <Card>
                <View style={home.row}>
                  <Text style={[styles.label, { flex: 1 }]}>{t('attention.title')}</Text>
                  <Badge count={attention} />
                </View>
                <Text style={styles.note}>
                  {t(attention === 1 ? 'attention.countOne' : 'attention.countMany', {
                    count: attention,
                  })}
                </Text>
                <Button
                  title={t('home.needsAttention', { count: attention })}
                  variant="secondary"
                  onPress={onNeedsAttention}
                />
              </Card>
            ) : null}
          </View>
        ) : null}
        {sync ? (
          <Card>
            <SyncIndicator sync={sync} onSyncNow={onSyncNow} />
          </Card>
        ) : null}
        {sync ? (
          <FuelPriceBoard
            fuel={sync.fuel}
            stationId={device.stationId}
            clockOffsetMs={sync.clockOffsetMs}
            now={now}
          />
        ) : null}
        {tiles.length > 0 ? (
          <View style={home.grid}>
            {tiles.map((tile) => (
              <Pressable
                key={tile.key}
                testID={`tile-${tile.key}`}
                accessibilityRole="button"
                accessibilityLabel={tile.label ?? tile.title}
                onPress={tile.onPress}
                style={({ pressed }) => [styles.card, home.tile, pressed && styles.pressed]}
              >
                <View style={home.row}>
                  <MaterialCommunityIcons name={tile.icon} size={32} color={colors.ink} />
                  {tile.badge ? <Badge count={tile.badge} /> : null}
                </View>
                <Text style={home.tileTitle}>{tile.title}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        <View style={home.footer}>
          <Button title={t('home.lock')} variant="text" onPress={onLock} />
          <Button title={t('home.switchUser')} variant="text" onPress={onSwitchUser} />
        </View>
        <Text style={styles.note}>{t('home.staffNumber', { number: session.staffNumber })}</Text>
        <Text style={styles.note}>
          {t(session.idleMinutes === 1 ? 'home.locksOne' : 'home.locksMany', {
            minutes: session.idleMinutes,
          })}
        </Text>
      </View>
    </ScrollView>
  );
}

function Badge({ count }: { count: number }) {
  return (
    <View style={home.badge}>
      <Text style={home.badgeText}>{count}</Text>
    </View>
  );
}

const home = {
  header: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  gear: {
    width: touchTarget.stationMinDp,
    height: touchTarget.stationMinDp,
    alignItems: 'center',
    justifyContent: 'center',
  },
  section: { ...heading(), fontSize: 18, color: colors.ink },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  tile: { flexBasis: '47%', flexGrow: 1, minHeight: 96, justifyContent: 'space-between' },
  tileTitle: { ...body(600), fontSize: 16, color: colors.ink },
  badge: {
    minWidth: 28,
    height: 28,
    borderRadius: 14,
    paddingHorizontal: 8,
    backgroundColor: colors.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { ...body(600), fontSize: 14, color: colors.white },
  footer: { flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
} as const;
