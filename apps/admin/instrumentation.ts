import type { Instrumentation } from 'next';
import type { ErrorReports } from '@dip-ledger/error-reports/server';

// NFR-13 (ADR 0036): errors of the server that hands out the pages.
let reports: ErrorReports | null = null;

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { createErrorReports } = await import('@dip-ledger/error-reports/server');
  reports = createErrorReports({
    dsn: process.env.GLITCHTIP_DSN,
    app: 'admin',
    release: process.env.RELEASE,
    environment: process.env.APP_ENVIRONMENT,
  });
}

export const onRequestError: Instrumentation.onRequestError = (error, request, context) => {
  // The route's pattern, never the address that was asked for.
  reports?.error(error, { route: context.routePath, method: request.method });
};
