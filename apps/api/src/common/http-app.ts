import { HttpAdapterHost } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ReportingFilter } from './error-reports.js';
import { onlyFromOwnPages } from './own-pages.js';

/**
 * DEV-05: a phone sends up to 100 changes in one upload, and 100 shop sales of a few lines are more than Express's
 * 100 KB. A refused upload would wait on the phone for ever. Files never come this way: they go to the storage.
 */
export const BODY_LIMIT = '2mb';

/**
 * BIL-04: a webhook's signature covers the exact bytes Paystack sent, so they are kept beside the JSON.
 * NFR-04: JSON is the only body the API reads. Without `bodyParser: false` Nest reads what a plain form sends as well.
 */
export const HTTP_OPTIONS = { rawBody: true, bodyParser: false } as const;

/** What the API and its tests set on the server before it listens. */
export function configureHttp(app: NestExpressApplication): void {
  app.use(onlyFromOwnPages);
  app.useBodyParser('json', { limit: BODY_LIMIT });
  app.useGlobalFilters(new ReportingFilter(app.get(HttpAdapterHost).httpAdapter));
}
