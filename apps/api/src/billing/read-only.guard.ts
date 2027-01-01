import {
  ForbiddenException,
  Inject,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { subscriptions, type TenantDatabase } from '@dip-ledger/db';
import { SUBSCRIPTION_READ_ONLY } from '@dip-ledger/contracts';
import { subscriptionState } from '@dip-ledger/domain';
import type { ApiRequest } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { READ_ONLY_ROUTES } from './read-only-access.js';

/**
 * BR-SUB-02, BR-SUB-03: refuses a write while the business is read-only, unless the table lets it through. The
 * state is read on every write, so a payment opens the business again with the next request.
 */
@Injectable()
export class ReadOnlyGuard implements CanActivate {
  constructor(@Inject(TENANT_DATABASE) private readonly db: TenantDatabase) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ApiRequest & { route?: { path?: string } }>();
    const method = request.method ?? '';
    if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return true;
    const path = request.route?.path ?? '';
    const access = READ_ONLY_ROUTES[`${method} ${path}`] ?? READ_ONLY_ROUTES[`ALL ${path}`];
    const tenantId = request.auth?.tenantId;
    if (access === 'allowed' || !tenantId) return true;
    const [subscription] = await this.db.withTenant(
      { tenantId, userId: request.auth!.userId },
      (tx) => tx.select().from(subscriptions),
    );
    const state = subscription && subscriptionState(subscription, new Date());
    if (!state?.readOnly) return true;
    if (state.suspended)
      throw new ForbiddenException({
        code: SUBSCRIPTION_READ_ONLY,
        message:
          'Dip Ledger has suspended this business, so nothing new can be started. Your records and reports are still here. The owner has an email with the reason.',
      });
    throw new ForbiddenException({
      code: SUBSCRIPTION_READ_ONLY,
      message:
        'Your subscription has ended, so nothing new can be started. Your records and reports are still here. The owner can choose a plan under Billing to carry on.',
    });
  }
}
