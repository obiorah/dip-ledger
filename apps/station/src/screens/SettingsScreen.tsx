import type { RegisteredDevice } from '@dip-ledger/contracts';
import type { StaffSession } from '../api';
import { APP_VERSION } from '../app-version';
import { t } from '../i18n';
import { LegalLinks } from '../legal-links';
import { Button, Card, FigureRow, Screen } from '../ui';

/**
 * NFR-16: the home's settings button. Read only: this device, its station, the app version and the
 * person signed in.
 * TODO(PRD-GAP): the PRD names no station-app settings. Which settings belong here (changing your own
 * PIN, text size, language), and may a manager change any of them on the device?
 */
export function SettingsScreen({
  device,
  session,
  stationName,
  onWalkthrough,
  onBack,
}: {
  device: RegisteredDevice;
  session: StaffSession;
  stationName?: string;
  /** ONB-07: shows the walkthrough again. */
  onWalkthrough: () => void;
  onBack: () => void;
}) {
  return (
    <Screen onBack={onBack} scroll title={t('settings.title')}>
      <Card>
        <FigureRow label={t('settings.station')} value={stationName ?? device.stationName} />
        <FigureRow label={t('settings.device')} value={device.deviceName} />
        <FigureRow label={t('settings.version')} value={APP_VERSION} />
        <FigureRow label={t('settings.staffNumber')} value={session.staffNumber} />
        <FigureRow
          label={t('settings.locks')}
          value={t('settings.minutes', { minutes: session.idleMinutes })}
        />
      </Card>
      <Button title={t('tour.again')} variant="secondary" onPress={onWalkthrough} />
      <LegalLinks />
    </Screen>
  );
}
