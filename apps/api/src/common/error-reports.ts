import { readFileSync } from 'node:fs';
import { type ArgumentsHost, Catch, ConsoleLogger, HttpException } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { createErrorReports, type ErrorReports } from '@dip-ledger/error-reports/server';
import type { ApiRequest } from './http.js';

// NFR-13 (ADR 0036): what goes wrong in the API and the worker, to GlitchTip. What is logged as an error is
// reported, so no part of the code has to think of it. What may leave is decided in @dip-ledger/error-reports.

let reports: ErrorReports | null = null;
/** Errors reported with their route already; Nest logs the same ones again. */
const reported = new WeakSet<object>();

export function startErrorReports(app: 'api' | 'worker'): ErrorReports {
  reports = createErrorReports({
    dsn: process.env.GLITCHTIP_DSN,
    app,
    release: process.env.RELEASE || releaseOfImage(),
    environment: process.env.APP_ENVIRONMENT,
  });
  return reports;
}

/** The commit the image was built from (infra/docker/Dockerfile); on a PC there is no such file. */
function releaseOfImage(): string | undefined {
  try {
    return readFileSync(new URL('../../../../RELEASE', import.meta.url), 'utf8').trim();
  } catch {
    return undefined;
  }
}

/** Stops reporting; for tests. */
export const stopErrorReports = () => void (reports = null);

/** Logs as Nest does, and reports each error. Warnings are not reported: they are tried again. */
export class ReportingLogger extends ConsoleLogger {
  override error(message: unknown, ...rest: unknown[]): void {
    super.error(message as string, ...(rest as string[]));
    if (!reports) return;
    const context = rest.at(-1);
    const tags = { logger: typeof context === 'string' ? context : null };
    if (message instanceof Error) {
      if (!reported.has(message)) reports.error(message, tags);
    } else if (typeof message === 'string') reports.message(message, tags);
  }
}

/** Answers as before. An error that is ours, and not the caller's, is reported with its route and business. */
@Catch()
export class ReportingFilter extends BaseExceptionFilter {
  override catch(exception: unknown, host: ArgumentsHost): void {
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    // 503 is how the API says that something is not set up, or is away for a moment.
    if (reports && status >= 500 && status !== 503 && host.getType() === 'http') {
      const request = host
        .switchToHttp()
        .getRequest<ApiRequest & { route?: { path?: string }; method?: string }>();
      reports.error(exception, {
        // The route's pattern, never the address that was asked for.
        route: request.route?.path ?? null,
        method: request.method ?? null,
        status,
        tenant_id:
          request.auth?.tenantId ??
          request.credentialDevice?.tenantId ??
          request.revokedDevice?.tenantId ??
          null,
      });
      if (exception instanceof Error) reported.add(exception);
    }
    super.catch(exception, host);
  }
}

/** Node ends the process after such an error; the report goes first, for two seconds at most. */
export function reportCrashes(): void {
  process.on('uncaughtException', (error) => {
    console.error(error);
    reports?.error(error, { logger: 'crash' });
    void (reports?.flush() ?? Promise.resolve()).finally(() => process.exit(1));
  });
}
