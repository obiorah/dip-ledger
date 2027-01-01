import {
  createStackParser,
  createTransport,
  linkedErrorsIntegration,
  Scope,
  type BaseTransportOptions,
} from '@sentry/core';
import { nodeStackLineParser, ServerRuntimeClient } from '@sentry/core/server';
import { cleanEvent, notTooOften, type ReportTags } from './clean.js';

export type { ReportTags } from './clean.js';

// NFR-13 (ADR 0036): errors of the API, the worker and the pages' servers, to GlitchTip. Only the SDK's sender is used,
// with none of what it can collect by itself: no requests, no breadcrumbs, no tracing, no machine name.

export interface ErrorReports {
  /** Never throws and never waits. */
  error(error: unknown, tags?: ReportTags): void;
  message(text: string, tags?: ReportTags): void;
  /** Before the process ends. */
  flush(ms?: number): Promise<void>;
}

export interface ReportSettings {
  /** GLITCHTIP_DSN. Empty: nothing is sent. */
  dsn: string | undefined;
  /** api, worker, web or admin. */
  app: string;
  release: string | undefined;
  environment: string | undefined;
}

const OFF: ErrorReports = {
  error: () => undefined,
  message: () => undefined,
  flush: async () => undefined,
};

const transport = (options: BaseTransportOptions & { headers?: Record<string, string> }) =>
  createTransport(options, async ({ body }) => {
    const response = await fetch(options.url, {
      method: 'POST',
      body: body as BodyInit,
      headers: options.headers,
      signal: AbortSignal.timeout(10_000),
    });
    // Read to the end, or the connection is not given back.
    await response.arrayBuffer();
    return { statusCode: response.status };
  });

/** What Postgres says about a failed query, without its words: they can hold what somebody typed. */
function databaseTags(error: unknown): ReportTags {
  for (
    let each = error, depth = 0;
    each instanceof Error && depth < 5;
    each = each.cause, depth++
  ) {
    const { code, table, constraint } = each as Error & Record<string, unknown>;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) && 'severity' in each)
      return {
        db_code: code,
        ...(typeof table === 'string' ? { db_table: table } : {}),
        ...(typeof constraint === 'string' ? { db_constraint: constraint } : {}),
      };
  }
  return {};
}

export function createErrorReports(settings: ReportSettings): ErrorReports {
  if (!settings.dsn) return OFF;
  const mayGo = notTooOften();
  const client = new ServerRuntimeClient({
    dsn: settings.dsn,
    release: settings.release || undefined,
    environment: settings.environment || undefined,
    platform: 'node',
    integrations: [linkedErrorsIntegration()],
    stackParser: createStackParser(nodeStackLineParser()),
    transport,
    sendClientReports: false,
    dataCollection: { userInfo: false },
    beforeSend: (event) => {
      const clean = cleanEvent(event);
      return mayGo(clean) ? clean : null;
    },
  });
  client.init();
  // An address that is not one: say so once, and go on without reports.
  if (!client.getDsn()) {
    console.error('GLITCHTIP_DSN is not an address of GlitchTip, so errors are not reported.');
    return OFF;
  }
  const scopeOf = (tags: ReportTags) => {
    const scope = new Scope();
    scope.setTags({ app: settings.app, ...tags });
    return scope;
  };
  const quietly = (send: () => void) => {
    try {
      send();
    } catch {
      // A report that fails must not become an error of its own.
    }
  };
  return {
    error: (error, tags = {}) =>
      quietly(() =>
        client.captureException(error, {}, scopeOf({ ...databaseTags(error), ...tags })),
      ),
    message: (text, tags = {}) =>
      quietly(() => client.captureMessage(text, 'error', {}, scopeOf(tags))),
    flush: async (ms = 2_000) => {
      await client.flush(ms);
    },
  };
}
