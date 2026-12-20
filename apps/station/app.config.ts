import type { ConfigContext, ExpoConfig } from 'expo/config';

// Adds Firebase's Android config, which push messages need (NOT-01) and which is not in the repo: on EAS it is
// the secret file GOOGLE_SERVICES_JSON (docs/station-device.md). Without it the app builds without push.
export default ({ config }: ConfigContext): ExpoConfig => {
  const googleServicesFile = process.env.GOOGLE_SERVICES_JSON;
  return {
    ...(config as ExpoConfig),
    android: { ...config.android, ...(googleServicesFile ? { googleServicesFile } : {}) },
  };
};
