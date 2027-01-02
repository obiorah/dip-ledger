import type { Event, StackFrame } from '@sentry/core';
import { cleanEvent, notTooOften, type ReportTags } from './clean.js';

// NFR-13 (ADR 0036): errors of the station app. A phone is offline for hours, so what was cleaned waits in a small file
// and goes when the server can be reached. The SDK is loaded only when there is something to send, so that it costs a
// cold start nothing.

/** The most that waits: about 100 KB. Above it the oldest go. */
export const MOST_WAITING = 20;
/** GlitchTip keeps 30 days; a fault older than this is of a version nobody looks at any more. */
export const KEEP_MS = 14 * 24 * 60 * 60_000;
/** After an error, before anything is done with it: a sale that is being saved goes first. */
const LATER_MS = 2_000;
const SEND_TIMEOUT_MS = 10_000;

export interface PhoneReportStore {
  read(): Promise<string | null>;
  write(text: string): Promise<void>;
  /** For an error that ends the app: nothing that waits would still run. */
  readNow(): string | null;
  writeNow(text: string): void;
}

export interface PhoneReports {
  /** Never throws and never waits. */
  error(error: unknown, tags?: ReportTags): void;
  /** The app is about to stop: cleaned and kept at once. */
  fatal(error: unknown): void;
  /** The server was reached, so this is a good moment to send what waits. */
  send(): Promise<void>;
}

const OFF: PhoneReports = {
  error: () => undefined,
  fatal: () => undefined,
  send: async () => undefined,
};

/** What our own API refused, and a phone without a connection, are not errors of the app. */
function isExpected(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { status } = error as Error & { status?: unknown };
  return (
    (typeof status === 'number' && status < 500) ||
    error.name === 'NetworkError' ||
    error.name === 'AbortError' ||
    /Network request failed|Network request timed out/.test(error.message)
  );
}

/** Hermes writes `at name (address at index.android.bundle:1:2345)`; the source map of the build turns it into ours. */
export function hermesFrames(stack: string | undefined): StackFrame[] {
  const frames: StackFrame[] = [];
  for (const line of (stack ?? '').split('\n').slice(0, 60)) {
    const match =
      /^\s*at (?:(.{1,200}?) \()?(?:address at )?([^()\s]{1,400}):(\d+):(\d+)\)?\s*$/.exec(line);
    if (match)
      frames.push({
        function: match[1],
        filename: match[2],
        lineno: Number(match[3]),
        colno: Number(match[4]),
        in_app: true,
      });
  }
  // Sentry's order: where it began first, where it failed last.
  return frames.reverse();
}

function exceptions(error: unknown) {
  const values: { type: string; value: string; stacktrace: { frames: StackFrame[] } }[] = [];
  let each: unknown = error;
  for (let depth = 0; depth < 3 && each != null; depth++) {
    const known = each instanceof Error ? each : null;
    values.push({
      type: known ? known.name : 'Error',
      value: known ? known.message : typeof each === 'string' ? each : 'Something else was thrown',
      stacktrace: { frames: hermesFrames(known ? known.stack : undefined) },
    });
    each = known ? known.cause : null;
  }
  return values.reverse();
}

const newId = () =>
  Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');

export function createPhoneReports(settings: {
  /** Empty: nothing is kept or sent. */
  dsn: string | undefined;
  release: string;
  environment: string | undefined;
  store: PhoneReportStore;
  tags?: () => ReportTags;
  fetch?: typeof fetch;
  now?: () => number;
}): PhoneReports {
  const { dsn, store } = settings;
  if (!dsn) return OFF;
  const now = settings.now ?? Date.now;
  const mayGo = notTooOften(now);
  let sending: Promise<void> | null = null;
  // One change of the file after the other.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const mine = last.then(work, work);
    last = mine.catch(() => undefined);
    return mine;
  };

  const eventOf = (error: unknown, level: 'error' | 'fatal', at: number, tags: ReportTags) =>
    cleanEvent({
      event_id: newId(),
      timestamp: at / 1000,
      platform: 'javascript',
      level,
      release: settings.release,
      environment: settings.environment || undefined,
      tags: { app: 'station', ...settings.tags?.(), ...tags },
      exception: { values: exceptions(error) },
    });

  const waitingIn = (text: string | null): Event[] => {
    try {
      const events: unknown = JSON.parse(text ?? '[]');
      return Array.isArray(events)
        ? (events as Event[]).filter((each) => now() - (each.timestamp ?? 0) * 1000 < KEEP_MS)
        : [];
    } catch {
      // Half written when the phone went off.
      return [];
    }
  };
  const withOne = (text: string | null, event: Event) =>
    JSON.stringify([...waitingIn(text), event].slice(-MOST_WAITING));

  const post = async (event: Event): Promise<'done' | 'later'> => {
    const sdk = await import('@sentry/core');
    const address = sdk.makeDsn(dsn);
    if (!address) return 'later';
    const envelope = sdk.createEventEnvelope(
      // Or GlitchTip is asked to note the phone's internet address.
      { ...event, sdk: { name: 'dip-ledger.station', settings: { infer_ip: 'never' } } },
      address,
    );
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), SEND_TIMEOUT_MS);
    try {
      const response = await (settings.fetch ?? fetch)(
        sdk.getEnvelopeEndpointWithUrlEncodedAuth(address),
        {
          method: 'POST',
          body: sdk.serializeEnvelope(envelope) as string,
          signal: stop.signal,
        },
      );
      // Refused for what it is: it would be refused again. Too many, or a fault there: later.
      return response.status === 429 || response.status >= 500 ? 'later' : 'done';
    } catch {
      return 'later';
    } finally {
      clearTimeout(timer);
    }
  };

  const sendAll = async () => {
    for (let count = 0; count < MOST_WAITING; count++) {
      const [first] = waitingIn(await inTurn(() => store.read()));
      if (!first || (await post(first)) === 'later') return;
      await inTurn(async () => {
        const rest = waitingIn(await store.read()).filter(
          ({ event_id }) => event_id !== first.event_id,
        );
        await store.write(JSON.stringify(rest));
      });
    }
  };
  const send = () =>
    (sending ??= sendAll()
      .catch(() => undefined)
      .finally(() => {
        sending = null;
      }));

  return {
    error: (error, tags = {}) => {
      if (isExpected(error)) return;
      const at = now();
      setTimeout(() => {
        try {
          const event = eventOf(error, 'error', at, tags);
          if (!mayGo(event)) return;
          void inTurn(async () => store.write(withOne(await store.read(), event)))
            .then(send)
            .catch(() => undefined);
        } catch {
          // A report that fails must not become an error of its own.
        }
      }, LATER_MS);
    },
    fatal: (error) => {
      try {
        const event = eventOf(error, 'fatal', now(), {});
        if (mayGo(event)) store.writeNow(withOne(store.readNow(), event));
      } catch {
        // The app is stopping already.
      }
    },
    send,
  };
}
