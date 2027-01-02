// PERF-1, PERF-2: the build for the phone check writes two times to Android's log, and soak/phone-check.mjs reads them on
// the PC. Only how long, never what. Every other build writes nothing.

const MEASURED = process.env.EXPO_PUBLIC_APP_ENVIRONMENT === 'phone-check';

/** The first screen is drawn: a cold start ends here. */
export function tellReady(): void {
  if (MEASURED) console.info('[speed] ready');
}

/** From the tap to the commit in the phone's own database. */
export function tellSaved(table: string, startedAt: number): void {
  if (MEASURED) console.info(`[speed] saved ${table} ${Date.now() - startedAt}`);
}
