import {
  Injectable,
  Logger,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
  type OnModuleDestroy,
} from '@nestjs/common';
import { tap, type Observable } from 'rxjs';
import type { ApiRequest } from '../common/http.js';
import { LiveBus } from './live-bus.js';

/** Many records of one moment (a phone that comes back with a day of them) are told once. */
export const TOLD_AFTER_MS = 2_000;

/**
 * PERF-5: after any request that may have recorded something in a business, from a phone or from the back office, tells its
 * open dashboards that something changed. It knows nothing of what: the page decides when it loads again.
 */
@Injectable()
export class RecordChangesInterceptor implements NestInterceptor, OnModuleDestroy {
  private readonly logger = new Logger(RecordChangesInterceptor.name);
  private readonly waiting = new Map<string, NodeJS.Timeout>();

  constructor(private readonly bus: LiveBus) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<ApiRequest>();
    const tenantId = request.auth?.tenantId;
    // Reading one's own messages records nothing that a dashboard shows.
    if (!tenantId || request.method === 'GET' || request.originalUrl.startsWith('/notifications'))
      return next.handle();
    return next.handle().pipe(tap({ complete: () => this.tell(tenantId) }));
  }

  private tell(tenantId: string): void {
    if (this.waiting.has(tenantId)) return;
    const timer = setTimeout(() => {
      this.waiting.delete(tenantId);
      this.bus
        .publish({ tenantId, userId: null })
        .catch((error: unknown) => this.logger.error(`Dashboards not told: ${String(error)}`));
    }, TOLD_AFTER_MS);
    this.waiting.set(tenantId, timer.unref());
  }

  onModuleDestroy(): void {
    for (const timer of this.waiting.values()) clearTimeout(timer);
  }
}
