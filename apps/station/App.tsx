import { IBMPlexMono_500Medium, IBMPlexMono_600SemiBold } from '@expo-google-fonts/ibm-plex-mono';
import { Inter_400Regular, Inter_500Medium, Inter_600SemiBold } from '@expo-google-fonts/inter';
import {
  PlusJakartaSans_500Medium,
  PlusJakartaSans_700Bold,
  PlusJakartaSans_800ExtraBold,
} from '@expo-google-fonts/plus-jakarta-sans';
import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import { useMemo } from 'react';
import {
  createStationApi,
  createSyncRefusals,
  watchServerContact,
  watchSyncRefusals,
} from './src/api';
import { secureDeviceStore } from './src/device-store';
import { recordContact } from './src/offline-sign-in';
import { CameraScanner } from './src/screens/CameraScanner';
import { phonePush } from './src/push';
import { sharePdf } from './src/share-pdf';
import { createPowerSyncLocal } from './src/sync/powersync';
import { secureStaffVault } from './src/staff-vault';
import { StationApp } from './src/StationApp';
import { Screen } from './src/ui';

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

export default function App() {
  const [fontsLoaded, fontError] = useFonts(FONTS);
  const apiUrl = process.env.EXPO_PUBLIC_API_URL;
  const api = useMemo(
    () =>
      apiUrl ? watchServerContact(createStationApi(apiUrl), recordContact(secureStaffVault)) : null,
    [apiUrl],
  );
  const refusals = useMemo(() => createSyncRefusals(), []);
  const local = useMemo(
    () => (api ? createPowerSyncLocal(watchSyncRefusals(api, refusals.report)) : undefined),
    [api, refusals],
  );
  if (!fontsLoaded && !fontError) return null;
  if (!api) {
    return (
      <Screen
        title="Dip Ledger is not configured"
        subtitle="This build has no EXPO_PUBLIC_API_URL. Rebuild it with the API's address."
      >
        {null}
      </Screen>
    );
  }
  return (
    <>
      <StationApp
        api={api}
        store={secureDeviceStore}
        vault={secureStaffVault}
        Scanner={CameraScanner}
        local={local}
        syncRefusals={refusals}
        sharePdf={sharePdf}
        push={phonePush}
      />
      <StatusBar style="dark" />
    </>
  );
}
