import { t } from './src/i18n';
import { IBMPlexMono_500Medium, IBMPlexMono_600SemiBold } from '@expo-google-fonts/ibm-plex-mono';
import { Inter_400Regular, Inter_500Medium, Inter_600SemiBold } from '@expo-google-fonts/inter';
import {
  PlusJakartaSans_500Medium,
  PlusJakartaSans_700Bold,
  PlusJakartaSans_800ExtraBold,
} from '@expo-google-fonts/plus-jakarta-sans';
import { useFonts } from 'expo-font';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo } from 'react';
import {
  createStationApi,
  createSyncRefusals,
  watchServerContact,
  watchSyncRefusals,
} from './src/api';
import { secureDeviceStore } from './src/device-store';
import { sendErrorReports, startErrorReports } from './src/error-reports';
import { ErrorScreen } from './src/ErrorScreen';
import { recordContact } from './src/offline-sign-in';
import { CameraScanner } from './src/screens/CameraScanner';
import { PhotoCamera, PhotoCameraContext } from './src/photos/PhotoCamera';
import { phonePush } from './src/push';
import { sharePdf } from './src/share-pdf';
import { createPowerSyncLocal } from './src/sync/powersync';
import { secureStaffVault } from './src/staff-vault';
import { tellReady } from './src/speed';
import { StationApp } from './src/StationApp';
import { Screen } from './src/ui';
import { secureWalkthroughSeen } from './src/walkthrough/seen';

// The API's URL comes from configuration, never from code: EXPO_PUBLIC_API_URL, inlined by Expo at
// build time. On a USB phone with `adb reverse` it is http://localhost:4000 (docs/station-device.md).
// NFR-16: a release build embeds these faces (the expo-font plugin in app.json), so they are ready at
// once. A development client loading JavaScript from Metro gets them here; the app waits for them,
// and starts with the system face if loading fails rather than not start at all.
const FONTS = {
  PlusJakartaSans_500Medium,
  PlusJakartaSans_700Bold,
  PlusJakartaSans_800ExtraBold,
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  IBMPlexMono_500Medium,
  IBMPlexMono_600SemiBold,
};

// NFR-13: before anything is drawn, so that a fault of the first screen is seen too.
startErrorReports();

// NFR-16: the splash (ink, with the reversed lockup; app.json) stays up until the faces are loaded and
// the app has read this device's record, so the first screen appears whole.
void SplashScreen.preventAutoHideAsync().catch(() => undefined);
const hideSplash = () => void SplashScreen.hideAsync().catch(() => undefined);
const showFirst = () => {
  hideSplash();
  tellReady();
};

export default function App() {
  const [fontsLoaded, fontError] = useFonts(FONTS);
  const apiUrl = process.env.EXPO_PUBLIC_API_URL;
  const contact = useMemo(() => recordContact(secureStaffVault), []);
  const api = useMemo(
    () =>
      apiUrl
        ? watchServerContact(createStationApi(apiUrl), () => {
            sendErrorReports();
            return contact();
          })
        : null,
    [apiUrl, contact],
  );
  const refusals = useMemo(() => createSyncRefusals(), []);
  const local = useMemo(
    () => (api ? createPowerSyncLocal(watchSyncRefusals(api, refusals.report)) : undefined),
    [api, refusals],
  );
  const fontsReady = fontsLoaded || Boolean(fontError);
  useEffect(() => {
    if (fontsReady && !api) hideSplash();
  }, [fontsReady, api]);
  if (!fontsReady) return null;
  if (!api) {
    return (
      <Screen title={t('app.notConfigured')} subtitle={t('app.noApiUrl')}>
        {null}
      </Screen>
    );
  }
  return (
    <ErrorScreen onShown={hideSplash}>
      <PhotoCameraContext.Provider value={PhotoCamera}>
        <StationApp
          api={api}
          store={secureDeviceStore}
          vault={secureStaffVault}
          Scanner={CameraScanner}
          local={local}
          syncRefusals={refusals}
          sharePdf={sharePdf}
          push={phonePush}
          walkthrough={secureWalkthroughSeen}
          onReady={showFirst}
        />
        <StatusBar style="dark" />
      </PhotoCameraContext.Provider>
    </ErrorScreen>
  );
}
