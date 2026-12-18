import { StatusBar } from 'expo-status-bar';
import { useMemo } from 'react';
import { createStationApi } from './src/api';
import { secureDeviceStore } from './src/device-store';
import { CameraScanner } from './src/screens/CameraScanner';
import { createPowerSyncLocal } from './src/sync/powersync';
import { StationApp } from './src/StationApp';
import { Screen } from './src/ui';

// The API's URL comes from configuration, never from code: EXPO_PUBLIC_API_URL, inlined by Expo at
// build time. On a USB phone with `adb reverse` it is http://localhost:4000 (docs/station-device.md).
export default function App() {
  const apiUrl = process.env.EXPO_PUBLIC_API_URL;
  const api = useMemo(() => (apiUrl ? createStationApi(apiUrl) : null), [apiUrl]);
  const local = useMemo(() => (api ? createPowerSyncLocal(api) : undefined), [api]);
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
      <StationApp api={api} store={secureDeviceStore} Scanner={CameraScanner} local={local} />
      <StatusBar style="dark" />
    </>
  );
}
