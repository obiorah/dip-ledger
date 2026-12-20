import { render, screen } from '@testing-library/react-native';
import App from './App';

jest.mock('expo-camera', () => ({
  CameraView: () => null,
  useCameraPermissions: () => [null, jest.fn()],
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('./src/push', () => ({ phonePush: undefined }));

// The real on-device database is native (op-sqlite); App only needs to hand one to StationApp.
jest.mock('./src/sync/powersync', () => {
  const { memoryLocalSync } = jest.requireActual('./src/sync/local-sync');
  return { createPowerSyncLocal: () => memoryLocalSync() };
});

afterEach(() => {
  delete process.env.EXPO_PUBLIC_API_URL;
});

it('DEV-01 refuses to start without an API address, rather than guess one', async () => {
  delete process.env.EXPO_PUBLIC_API_URL;
  await render(<App />);
  expect(screen.getByText('Dip Ledger is not configured')).toBeTruthy();
});

it('DEV-01 starts on the registration screen on a new device', async () => {
  process.env.EXPO_PUBLIC_API_URL = 'http://10.0.2.2:4000';
  await render(<App />);
  expect(await screen.findByText('Register this device')).toBeTruthy();
});
