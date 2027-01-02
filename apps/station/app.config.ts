import { color } from '@dip-ledger/ui/tokens';
import type { ConfigContext, ExpoConfig } from 'expo/config';

// Expo runs this file in Node, but the rest of the app has no Node types, and should not get them.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { existsSync, readFileSync } = require('node:fs') as {
  existsSync: (path: string) => boolean;
  readFileSync: (path: string, encoding: 'utf8') => string;
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { execFileSync } = require('node:child_process') as {
  execFileSync: (file: string, args: string[], options: object) => string;
};

const LOCAL_FILE = './google-services.json';

type Plugins = NonNullable<ExpoConfig['plugins']>;

/** NFR-16: the colours Android draws outside the app, taken from the tokens rather than copied into app.json. */
const PLUGIN_COLOURS: Record<string, Record<string, string>> = {
  'expo-splash-screen': { backgroundColor: color.ink },
  'expo-notifications': { color: color.ink },
};

/**
 * A build whose server is the PC on the other end of the USB cable has no https. Android refuses that in any build but a
 * development one. A build with a real address never gets this.
 */
const OVER_USB = process.env.EXPO_PUBLIC_API_URL?.startsWith('http://localhost') ?? false;

function withColours(plugins: Plugins = []): Plugins {
  return plugins.map((plugin) => {
    const name = typeof plugin === 'string' ? plugin : plugin[0];
    const colours = name ? PLUGIN_COLOURS[name] : undefined;
    if (!name || !colours) return plugin;
    const options = typeof plugin === 'string' ? undefined : (plugin[1] as object | undefined);
    return [name, { ...options, ...colours }];
  });
}

function overUsb(plugin: Plugins[number]): Plugins[number] {
  if (!OVER_USB || !Array.isArray(plugin) || plugin[0] !== 'expo-build-properties') return plugin;
  const options = plugin[1] as { android?: object } | undefined;
  return [plugin[0], { ...options, android: { ...options?.android, usesCleartextTraffic: true } }];
}

/** NFR-13: the commit this build is made from, for the release of its error reports. */
function commitOf(projectRoot: string): string | undefined {
  // In Expo's cloud there is no git folder: scripts/apk.mjs sent the commit along, or the build knows it.
  const sent = `${projectRoot}/build-commit.txt`;
  if (existsSync(sent)) return readFileSync(sent, 'utf8').trim();
  const given = process.env.EAS_BUILD_GIT_COMMIT_HASH?.slice(0, 12);
  if (given) return given;
  try {
    const script = `${projectRoot}/../../scripts/release.mjs`;
    const commit = execFileSync('node', [script], { encoding: 'utf8', stdio: 'pipe' }).trim();
    return commit === 'unknown' ? undefined : commit;
  } catch {
    return undefined;
  }
}

// Adds Firebase's Android config, which push messages need (NOT-01) and which is never in the repo. EAS cloud
// builds get it from the secret file GOOGLE_SERVICES_JSON; builds on this machine use the gitignored copy next
// to this file (docs/station-device.md). Without either the app builds without push.
export default ({ config, projectRoot }: ConfigContext): ExpoConfig => {
  const googleServicesFile =
    process.env.GOOGLE_SERVICES_JSON ||
    (existsSync(`${projectRoot}/${LOCAL_FILE}`) ? LOCAL_FILE : undefined);
  return {
    ...(config as ExpoConfig),
    extra: { ...config.extra, commit: commitOf(projectRoot) },
    plugins: withColours(config.plugins).map(overUsb),
    android: {
      ...config.android,
      adaptiveIcon: { ...config.android?.adaptiveIcon, backgroundColor: color.ink },
      ...(googleServicesFile ? { googleServicesFile } : {}),
    },
  };
};
