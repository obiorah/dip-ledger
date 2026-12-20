import type { ConfigContext, ExpoConfig } from 'expo/config';

// Expo runs this file in Node, but the rest of the app has no Node types, and should not get them.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { existsSync } = require('node:fs') as { existsSync: (path: string) => boolean };

const LOCAL_FILE = './google-services.json';

// Adds Firebase's Android config, which push messages need (NOT-01) and which is never in the repo. EAS cloud
// builds get it from the secret file GOOGLE_SERVICES_JSON; builds on this machine use the gitignored copy next
// to this file (docs/station-device.md). Without either the app builds without push.
export default ({ config, projectRoot }: ConfigContext): ExpoConfig => {
  const googleServicesFile =
    process.env.GOOGLE_SERVICES_JSON ||
    (existsSync(`${projectRoot}/${LOCAL_FILE}`) ? LOCAL_FILE : undefined);
  return {
    ...(config as ExpoConfig),
    android: { ...config.android, ...(googleServicesFile ? { googleServicesFile } : {}) },
  };
};
