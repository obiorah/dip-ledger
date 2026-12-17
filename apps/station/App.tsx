import { StatusBar } from 'expo-status-bar';
import { useMemo } from 'react';
import { createStationApi } from './src/api';
import { secureDeviceStore } from './src/device-store';
import { CameraScanner } from './src/screens/CameraScanner';
import { StationApp } from './src/StationApp';
import { Screen } from './src/ui';

// The API's URL comes from configuration, never from code: EXPO_PUBLIC_API_URL, inlined by Expo at
// build time. On the Android emulator the machine's localhost is 10.0.2.2.
export default function App() {
  const apiUrl = process.env.EXPO_PUBLIC_API_URL;
  const api = useMemo(() => (apiUrl ? createStationApi(apiUrl) : null), [apiUrl]);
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
      <StationApp api={api} store={secureDeviceStore} Scanner={CameraScanner} />
      <StatusBar style="dark" />
    </>
  );
}
