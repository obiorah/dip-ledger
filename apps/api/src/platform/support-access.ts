import { ForbiddenException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import {
  and,
  gt,
  isNull,
  supportGrants,
  type ConsoleDatabase,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import { SUPPORT_USER_ID, supportAccess } from '@dip-ledger/domain';
import { AuditService } from '../audit/audit.service.js';
import type { ApiRequest, RequestAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { CONSOLE_DATABASE } from './console-database.js';
import { PLATFORM_AUTH, type PlatformAuth } from './platform-auth.js';
import { adminSession } from './platform.guard.js';

/** Names the business an admin looks into. It proves nothing: the console's own session and the grant do. */
const SECURE = process.env.API_URL?.startsWith('https:') ?? false;
/** Over https the browser itself keeps every other host from setting it. */
export const SUPPORT_COOKIE = SECURE ? '__Host-dl-support' : 'dl-support';
export const SUPPORT_ENDED = 'SUPPORT_ENDED';

/**
 * The only writes a grant to change things opens: how the stations are set up. A route that is not here is refused.
 *
 * TODO(PRD-GAP): ADM-06 says only that write access needs a separate grant, not what it covers. Default: this list,
 * with no money, stock, prices, people, devices, billing or support access in it.
 */
export const SUPPORT_WRITES: readonly string[] = [
  'PATCH /settings',
  'PATCH /stations/:id',
  'PATCH /tanks/:id',
  'PUT /tanks/:id/calibration',
  'PATCH /pumps/:id',
  'PATCH /nozzles/:id',
];
/** Writes its own entry, and changes nothing of the business. */
const PAGE_VIEW = 'POST /support/page-views';
/** What the frame around every page asks again and again: nothing of the business's records is in it. */
const FRAME: readonly string[] = ['GET /me', 'GET /entitlements', 'GET /notifications'];
/** The same address read again within this time is one entry. */
const SAME_READ_MS = 60_000;

/** The grants that could be in force; supportAccess decides which are. */
export const openGrants = (tx: TenantTx, now: Date) =>
  tx
    .select()
    .from(supportGrants)
    .where(and(isNull(supportGrants.endedAt), gt(supportGrants.expiresAt, now)));

/**
 * ADM-06, ROLE-07: lets a platform admin into the business whose owner opened it. Everything is asked again on every
 * request, so it ends with the next one when the owner takes it back, the time is up, or the admin signs out. What is
 * read is in the business's audit log before it is answered.
 */
@Injectable()
export class SupportAccess {
  private readonly lately = new Map<string, number>();

  constructor(
    @Inject(PLATFORM_AUTH) private readonly auth: PlatformAuth | null,
    @Inject(CONSOLE_DATABASE) private readonly console: ConsoleDatabase | null,
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
  ) {}

  /** Null when the browser is not in a business this way; then it is an ordinary request. */
  async enter(request: ApiRequest, now = new Date()): Promise<RequestAuth | null> {
    const tenantId = supportTenant(request);
    if (tenantId === null) return null;
    // Never falls back to another session of this browser: that would show another business without a word.
    const ended = () =>
      new UnauthorizedException({
        code: SUPPORT_ENDED,
        message: 'Support access has ended. Ask the owner to open it again.',
      });
    const { origin } = request.headers;
    if (!this.auth || !this.console || (origin && origin !== process.env.APP_URL)) throw ended();
    const session = await adminSession(this.auth, this.console, request);
    if (!session?.admin.twoFactorEnabled) throw ended();

    const route = `${request.method} ${(request as { route?: { path?: string } }).route?.path ?? ''}`;
    const reads = ['GET', 'HEAD'].includes(request.method ?? '');
    const { email } = session.admin;
    const access = await this.db.withTenant({ tenantId, userId: null }, async (tx) => {
      const { read, write } = supportAccess(await openGrants(tx, now), now);
      if (!read) throw ended();
      if (!reads && route !== PAGE_VIEW && !(write && SUPPORT_WRITES.includes(route)))
        throw new ForbiddenException({
          code: 'SUPPORT_READ_ONLY',
          message: write
            ? 'Support can change only how the stations are set up.'
            : 'Support can look, and change nothing.',
        });
      const path = request.originalUrl;
      if (
        route !== PAGE_VIEW &&
        !FRAME.includes(route) &&
        !(reads && this.isRepeat(`${tenantId} ${session.sessionId} ${path}`, now))
      )
        await this.audit.record(
          tx,
          { tenantId, userId: SUPPORT_USER_ID, deviceId: null },
          {
            action: reads ? 'support.read' : 'support.write',
            entityType: 'support',
            after: {
              platformAdmin: email,
              [reads ? 'read' : 'asked']: reads ? path : `${request.method} ${path}`,
            },
          },
        );
      return { until: read, mayWrite: write !== null };
    });
    return {
      userId: SUPPORT_USER_ID,
      sessionToken: '',
      sessionId: session.sessionId,
      tenantId,
      deviceId: null,
      membershipId: SUPPORT_USER_ID,
      // The whole back office, as the owner sees it. What may be written is decided above, not by this role.
      assignments: [{ role: 'owner', stationId: null }],
      support: { email, ...access },
    };
  }

  private isRepeat(key: string, now: Date): boolean {
    const last = this.lately.get(key);
    if (last !== undefined && now.getTime() - last < SAME_READ_MS) return true;
    for (const [old, at] of this.lately)
      if (now.getTime() - at >= SAME_READ_MS) this.lately.delete(old);
    this.lately.set(key, now.getTime());
    return false;
  }
}

/** The business the cookie names; null without one. */
function supportTenant(request: ApiRequest): string | null {
  const value = new RegExp(`(?:^|;\\s*)${SUPPORT_COOKIE}=([^;]*)`).exec(
    request.headers.cookie ?? '',
  )?.[1];
  return value && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value) ? value : null;
}

export const supportCookie = (tenantId: string | null): string =>
  [
    `${SUPPORT_COOKIE}=${tenantId ?? ''}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    ...(SECURE ? ['Secure'] : []),
    ...(tenantId ? [] : ['Max-Age=0']),
  ].join('; ');
