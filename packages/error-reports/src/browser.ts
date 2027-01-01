import {
  BrowserClient,
  defaultStackParser,
  globalHandlersIntegration,
  linkedErrorsIntegration,
  makeFetchTransport,
  Scope,
  setCurrentClient,
} from '@sentry/browser';
import { cleanEvent, notTooOften } from './clean.js';

// NFR-13 (ADR 0036): errors of the pages themselves. Two things only: what the browser calls an uncaught error, and a
// page that React gave up on. No recording, no clicks, no addresses visited, no sessions.

let client: BrowserClient | null = null;
let scope: Scope | null = null;

export function startErrorReports(settings: {
  dsn: string | undefined;
  app: string;
  release: string | undefined;
  environment: string | undefined;
}): void {
  if (!settings.dsn || client) return;
  const mayGo = notTooOften();
  const made = new BrowserClient({
    dsn: settings.dsn,
    release: settings.release || undefined,
    environment: settings.environment || undefined,
    integrations: [globalHandlersIntegration(), linkedErrorsIntegration()],
    stackParser: defaultStackParser,
    transport: makeFetchTransport,
    sendClientReports: false,
    // Or GlitchTip is asked to note the visitor's internet address.
    dataCollection: { userInfo: false },
    beforeSend: (event) => {
      // No connection is the visitor's network, not our error; and their extensions are not ours either.
      const last = event.exception?.values?.at(-1);
      if (/Failed to fetch|NetworkError|Load failed/.test(last?.value ?? '')) return null;
      if (last?.stacktrace?.frames?.some((frame) => /^\w+-extension:/.test(frame.filename ?? '')))
        return null;
      const clean = cleanEvent({ ...event, tags: { ...event.tags, app: settings.app } });
      return mayGo(clean) ? clean : null;
    },
  });
  setCurrentClient(made);
  made.init();
  client = made;
  scope = new Scope();
}

/** A page that failed while it was drawn: React catches it, so the browser never calls it uncaught. */
export function reportPageError(error: unknown): void {
  try {
    client?.captureException(error, {}, scope ?? undefined);
  } catch {
    // A report that fails must not become an error of its own.
  }
}
