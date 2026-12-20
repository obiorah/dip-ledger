import type { ReactNode } from 'react';
import { Text } from 'react-native';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import type { StaffSession } from '../api';
import type { SyncSnapshot } from '../sync/local-sync';
import type { SyncResult } from '../sync/sync-now';
import { FuelPriceBoard } from '../FuelPriceBoard';
import { t } from '../i18n';
import { sellingShifts } from '../sync/shifts';
import { SyncIndicator } from '../SyncIndicator';
import { Button, Screen, styles } from '../ui';

/** The shell's home: the day's work first, then prices, the sync state and the device. */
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
  /** NOT-01: how many of this person's notifications are new. */
  unread: number;
  onNotifications: () => void;
  /** What needs doing first, above everything else. */
  notice?: ReactNode;
  now?: () => number;
}) {
  return (
    <Screen
      scroll
      title={`Hello, ${session.name}`}
      subtitle={`${sync?.stationName ?? device.stationName} · ${device.deviceName}`}
    >
      {notice}
      {sync && sellingShifts(sync.shifts, session.userId).length > 0 ? (
        <Button title={t('home.sell')} onPress={onSell} />
      ) : null}
      {sync && session.permissions?.includes('shift.open') ? (
        <Button title={t('home.shifts')} variant="secondary" onPress={onShifts} />
      ) : null}
      {sync && session.permissions?.includes('pump.test.record') ? (
        <Button title={t('home.pumpTests')} variant="secondary" onPress={onPumpTests} />
      ) : null}
      {sync ? (
        <Button
          title={unread ? t('home.notificationsNew', { count: unread }) : t('home.notifications')}
          variant="secondary"
          onPress={onNotifications}
        />
      ) : null}
      {sync ? (
        <FuelPriceBoard
          fuel={sync.fuel}
          stationId={device.stationId}
          clockOffsetMs={sync.clockOffsetMs}
          now={now}
        />
      ) : null}
      <Text style={styles.note}>Your staff number is {session.staffNumber}.</Text>
      <Text style={styles.note}>
        This device locks after {session.idleMinutes} minute{session.idleMinutes === 1 ? '' : 's'}{' '}
        without a touch.
      </Text>
      {sync ? (
        <SyncIndicator sync={sync} onSyncNow={onSyncNow} onNeedsAttention={onNeedsAttention} />
      ) : null}
      {session.permissions?.includes('pump.service.set') ? (
        <Button title="Pumps" variant="secondary" onPress={onPumps} />
      ) : null}
      <Button title="Lock now" variant="secondary" onPress={onLock} />
      <Button title="Switch user" variant="secondary" onPress={onSwitchUser} />
    </Screen>
  );
}
