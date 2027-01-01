import { color } from '@dip-ledger/ui';
import type { ExpoConfig } from 'expo/config';
import appConfig from '../app.config';
import app from '../app.json';

const resolve = (env: Record<string, string | undefined> = {}) => {
  const saved = process.env.GOOGLE_SERVICES_JSON;
  process.env.GOOGLE_SERVICES_JSON = env.GOOGLE_SERVICES_JSON;
  if (env.GOOGLE_SERVICES_JSON === undefined) delete process.env.GOOGLE_SERVICES_JSON;
  try {
    return appConfig({ config: app.expo as ExpoConfig, projectRoot: '/nowhere' } as never);
  } finally {
    if (saved === undefined) delete process.env.GOOGLE_SERVICES_JSON;
    else process.env.GOOGLE_SERVICES_JSON = saved;
  }
};
const options = (config: ExpoConfig, name: string) =>
  (
    config.plugins!.find((plugin) => Array.isArray(plugin) && plugin[0] === name) as [
      string,
      Record<string, unknown>,
    ]
  )[1];

it('NFR-04 Android copies nothing of a station’s records to a Google account', () => {
  expect(resolve().android!.allowBackup).toBe(false);
});

describe('NFR-16 the colours Android draws outside the app', () => {
  it('NFR-16 the icon background, splash and notification colour are the ink token', () => {
    const config = resolve();
    expect(config.android!.adaptiveIcon!.backgroundColor).toBe(color.ink);
    expect(options(config, 'expo-splash-screen')).toMatchObject({
      backgroundColor: color.ink,
      image: './assets/brand/dipledger-mark-512.png',
    });
    expect(options(config, 'expo-notifications')).toMatchObject({
      color: color.ink,
      icon: './assets/android-icon-monochrome.png',
      defaultChannel: 'alerts',
    });
  });

  it('NFR-16 NOT-01 keeps the package, project and the Firebase config path', () => {
    const config = resolve({ GOOGLE_SERVICES_JSON: '/secret/google-services.json' });
    expect(config.android!.package).toBe('com.dipledger.station');
    expect(config.extra!.eas.projectId).toBe(app.expo.extra.eas.projectId);
    expect(config.version).toBe(app.expo.version);
    expect(config.plugins).toHaveLength(app.expo.plugins.length);
    expect(config.android!.googleServicesFile).toBe('/secret/google-services.json');
    expect(resolve().android!.googleServicesFile).toBeUndefined();
  });
});
