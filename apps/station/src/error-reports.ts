import Constants from 'expo-constants';
import { File, Paths } from 'expo-file-system';
import {
  createPhoneReports,
  type PhoneReports,
  type PhoneReportStore,
} from '@dip-ledger/error-reports/phone';
import { APP_VERSION } from './app-version';

// NFR-13 (ADR 0036): errors of the station app, to GlitchTip. What may leave, and what waits while the phone is
// offline, is in packages/error-reports. Here: what counts as an error of the app, and where it waits.

const file = () => new File(Paths.document, 'error-reports.json');
const store: PhoneReportStore = {
  read: async () => (file().exists ? file().text() : null),
  write: async (text) => file().write(text),
  readNow: () => (file().exists ? file().textSync() : null),
  writeNow: (text) => file().writeSync(text),
};

/** "station@0.3.0+1a2b3c4d5e6f": the version, and the commit it was built from (app.config.ts). */
export function releaseName(commit: unknown): string {
  return `station@${APP_VERSION}${typeof commit === 'string' && commit ? `+${commit}` : ''}`;
}

let reports: PhoneReports | null = null;
let tenantId: string | null = null;

interface Runtime {
  ErrorUtils?: {
    getGlobalHandler(): (error: unknown, isFatal?: boolean) => void;
    setGlobalHandler(handler: (error: unknown, isFatal?: boolean) => void): void;
  };
  HermesInternal?: {
    enablePromiseRejectionTracker?(options: {
      allRejections: boolean;
      onUnhandled(id: number, error: unknown): void;
    }): void;
  };
}

/** Called once, before the app is drawn. Without EXPO_PUBLIC_GLITCHTIP_DSN it does nothing. */
export function startErrorReports(
  runtime: Runtime = globalThis as Runtime,
  make = createPhoneReports,
): void {
  const dsn = process.env.EXPO_PUBLIC_GLITCHTIP_DSN;
  if (!dsn || reports) return;
  const mine = make({
    dsn,
    release: releaseName(Constants.expoConfig?.extra?.commit),
    environment: process.env.EXPO_PUBLIC_APP_ENVIRONMENT,
    store,
    tags: () => ({ tenant_id: tenantId }),
  });
  reports = mine;
  const before = runtime.ErrorUtils?.getGlobalHandler();
  runtime.ErrorUtils?.setGlobalHandler((error, isFatal) => {
    if (isFatal) mine.fatal(error);
    else mine.error(error);
    before?.(error, isFatal);
  });
  // In development React Native shows these itself, and Hermes knows one listener only.
  if (!__DEV__)
    runtime.HermesInternal?.enablePromiseRejectionTracker?.({
      allRejections: true,
      onUnhandled: (_id, error) => mine.error(error),
    });
}

/** An error the app caught and went on from. `where` is a code name, never words of a person. */
export function reportError(error: unknown, where: string): void {
  reports?.error(error, { logger: where });
}

/** Which business the phone belongs to, by its random id. */
export function reportsOf(tenant: string | null): void {
  tenantId = tenant;
}

/** The server was just reached: what waits may go, at most once a minute. */
let triedAt = 0;
export function sendErrorReports(now = Date.now()): void {
  if (!reports || now - triedAt < 60_000) return;
  triedAt = now;
  void reports.send();
}
