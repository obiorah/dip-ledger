import { HttpAdapterHost } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ReportingFilter } from './error-reports.js';

/**
 * DEV-05: a phone sends up to 100 changes in one upload, and 100 shop sales of a few lines are more than Express's
 * 100 KB. A refused upload would wait on the phone for ever. Files never come this way: they go to the storage.
 */
export const BODY_LIMIT = '2mb';

/** BIL-04: a webhook's signature covers the exact bytes Paystack sent, so they are kept beside the JSON. */
export const HTTP_OPTIONS = { rawBody: true } as const;

/** What the API and its tests set on the server before it listens. */
export function configureHttp(app: NestExpressApplication): void {
  app.useBodyParser('json', { limit: BODY_LIMIT });
  app.useGlobalFilters(new ReportingFilter(app.get(HttpAdapterHost).httpAdapter));
}
