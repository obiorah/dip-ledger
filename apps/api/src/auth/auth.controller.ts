import { All, Controller, Inject, NotFoundException, Req, Res } from '@nestjs/common';
import type { TenantDatabase } from '@dip-ledger/db';
import { TENANT_DATABASE } from '../database/database.module.js';
import { toHeaders, type ApiRequest, type ApiResponse } from '../common/http.js';
import { AUTH } from './auth.tokens.js';
import { AUTH_ROUTES, type Auth } from './auth.config.js';
import { Public } from './decorators.js';
import { dropSessionPush } from '../notifications/push-tokens.js';

/**
 * Better Auth's endpoints under /auth (PLT-03, PLT-08). Only the paths in AUTH_ROUTES are passed on.
 * Each request runs inside withUser for the signed-in user (or none), so Better Auth's queries see
 * the user's own memberships and tenants and nothing else.
 */
@Controller('auth')
export class AuthController {
  constructor(
    @Inject(AUTH) private readonly auth: Auth,
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
  ) {}

  @Public()
  @All('*path')
  async handle(@Req() req: ApiRequest, @Res() res: ApiResponse): Promise<void> {
    const url = new URL(req.originalUrl, 'http://api.local');
    const path = url.pathname.replace(/^\/auth/, '');
    if (!AUTH_ROUTES.has(`${req.method ?? 'GET'} ${path}`)) throw new NotFoundException();

    const headers = toHeaders(req.headers);
    headers.delete('content-length');
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    if (hasBody) headers.set('content-type', 'application/json');
    const base = process.env.API_URL ?? 'http://localhost';
    const request = new Request(new URL(`${url.pathname}${url.search}`, base), {
      method: req.method,
      headers,
      body: hasBody ? JSON.stringify(req.body ?? {}) : undefined,
    });

    const session = await this.db.withUser(null, () => this.auth.api.getSession({ headers }));
    // NOT-07: before the session goes, while it still says which browser or device this is.
    if (session && path === '/sign-out')
      await dropSessionPush(this.db, {
        id: session.session.id,
        userId: session.user.id,
        deviceId: (session.session as { deviceId?: string | null }).deviceId ?? null,
      });
    const response = await this.db.withUser(session?.user.id ?? null, () =>
      this.auth.handler(request),
    );

    res.statusCode = response.status;
    response.headers.forEach((value, name) => {
      if (name !== 'set-cookie') res.setHeader(name, value);
    });
    const cookies = response.headers.getSetCookie();
    if (cookies.length > 0) res.setHeader('set-cookie', cookies);
    res.end(Buffer.from(await response.arrayBuffer()));
  }
}
