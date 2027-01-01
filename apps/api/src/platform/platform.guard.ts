import {
  applyDecorators,
  createParamDecorator,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { eq, platformAdmins, type ConsoleDatabase } from '@dip-ledger/db';
import { Public } from '../auth/decorators.js';
import { toHeaders, type ApiRequest } from '../common/http.js';
import type { PlatformAdmin } from './admin-log.js';
import { CONSOLE_DATABASE, notServed } from './console-database.js';
import { PLATFORM_AUTH, SESSION_MAX_MS, type PlatformAuth } from './platform-auth.js';

type PlatformRequest = ApiRequest & { platformAdmin?: PlatformAdmin };

/** The app and the console are one site to a browser, so a page of the app must not use the console's cookie. */
export function assertFromConsole(request: ApiRequest): void {
  const { origin } = request.headers;
  if (origin && origin !== process.env.ADMIN_URL)
    throw new ForbiddenException({ code: 'WRONG_ORIGIN', message: 'Use the platform console.' });
}

/** The signed-in admin, with or without the second factor set up; null when nobody is. */
export async function adminSession(
  auth: PlatformAuth,
  database: ConsoleDatabase,
  request: ApiRequest,
) {
  const found = await auth.api.getSession({ headers: toHeaders(request.headers) });
  if (!found || Date.now() - found.session.createdAt.getTime() > SESSION_MAX_MS) return null;
  // Read from the table on every request, so a removed admin is out with the next one.
  const [admin] = await database.tx((tx) =>
    tx.select().from(platformAdmins).where(eq(platformAdmins.id, found.user.id)),
  );
  return admin && !admin.deactivatedAt ? { admin, sessionId: found.session.id } : null;
}

/** ADM-01: a platform admin whose second factor is set up, and nobody else. A tenant's session counts for nothing. */
@Injectable()
export class PlatformAdminGuard implements CanActivate {
  constructor(
    @Inject(PLATFORM_AUTH) private readonly auth: PlatformAuth | null,
    @Inject(CONSOLE_DATABASE) private readonly database: ConsoleDatabase | null,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.auth || !this.database) throw notServed();
    const request = context.switchToHttp().getRequest<PlatformRequest>();
    assertFromConsole(request);
    const session = await adminSession(this.auth, this.database, request);
    if (!session) throw new UnauthorizedException('Sign in first');
    if (!session.admin.twoFactorEnabled)
      throw new ForbiddenException({
        code: 'SECOND_FACTOR_NEEDED',
        message: 'Set up your code app first.',
      });
    request.platformAdmin = { adminId: session.admin.id, email: session.admin.email };
    return true;
  }
}

/**
 * For a whole controller of the console. The tenant guards stand aside (`Public`) and this one takes their place:
 * the two come together here, so neither can be left out.
 */
export const PlatformAdminOnly = () => applyDecorators(Public(), UseGuards(PlatformAdminGuard));

export const CurrentAdmin = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const admin = context.switchToHttp().getRequest<PlatformRequest>().platformAdmin;
  if (!admin) throw new Error('CurrentAdmin used on a route without PlatformAdminOnly');
  return admin;
});
