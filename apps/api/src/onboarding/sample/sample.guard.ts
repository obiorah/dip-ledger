import {
  ForbiddenException,
  Inject,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { TenantDatabase } from '@dip-ledger/db';
import type { ApiRequest } from '../../common/http.js';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { isSample } from './is-sample.js';

/**
 * ONB-05 (ADR 0034): what does not work in sample data, because it would reach outside it: to people, to phones, to Dip
 * Ledger's own work, or to money. Everything else works as in a real business.
 */
export const NOT_IN_SAMPLE: readonly string[] = [
  // People and phones.
  'POST /staff/invitations',
  'POST /devices/registration-codes',
  'PUT /staff/:membershipId/contact',
  'PUT /me/contact',
  'POST /me/contact/put-away',
  'POST /notifications/push',
  // One station, as ADR 0034 says.
  'POST /stations',
  // Dip Ledger's team: looking in, and checking licences.
  'POST /support/grants',
  'POST /stations/:id/licence/upload',
  'POST /stations/:id/licence',
  // The plan.
  'GET /billing',
  'GET /billing/invoices/:id/pdf',
  'POST /billing/plan',
  'POST /billing/quote',
  'POST /billing/addons',
  'POST /billing/addons/quote',
  'POST /billing/addons/cancel',
  'POST /billing/pay',
  'POST /billing/returned',
  'POST /billing/cancel',
  'DELETE /billing/authorization',
  // A sample of a sample.
  'POST /sample',
];
const REFUSED = new Set(NOT_IN_SAMPLE);

@Injectable()
export class SampleGuard implements CanActivate {
  constructor(@Inject(TENANT_DATABASE) private readonly db: TenantDatabase) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ApiRequest & { route?: { path?: string } }>();
    const tenantId = request.auth?.tenantId;
    if (!tenantId || !REFUSED.has(`${request.method ?? ''} ${request.route?.path ?? ''}`))
      return true;
    if (!(await this.db.withTenant({ tenantId, userId: request.auth!.userId }, isSample)))
      return true;
    throw new ForbiddenException({
      code: 'SAMPLE_DATA',
      message: 'This is sample data, so that does not work here. Go back to your own business.',
    });
  }
}
