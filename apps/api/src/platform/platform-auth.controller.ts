import {
  All,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  NotFoundException,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import {
  and,
  eq,
  ne,
  platformAdmins,
  platformAdminSessions,
  type ConsoleDatabase,
} from '@dip-ledger/db';
import type { PlatformMe } from '@dip-ledger/contracts';
import { Public } from '../auth/decorators.js';
import { clientAddress } from '../common/client-address.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { toHeaders, type ApiRequest, type ApiResponse } from '../common/http.js';
import { logAdmin } from './admin-log.js';
import { CONSOLE_DATABASE, notServed } from './console-database.js';
import {
  PLATFORM_AUTH,
  PLATFORM_AUTH_PATH,
  PLATFORM_AUTH_ROUTES,
  type PlatformAuth,
} from './platform-auth.js';
import { adminSession, assertFromConsole } from './platform.guard.js';
import { CODE_USED, useCode } from './step-up.js';

/** The fields each route takes. Anything else is dropped, above all `trustDevice`: the code is asked every time. */
const FIELDS: Record<string, readonly string[]> = {
  '/sign-in/email': ['email', 'password'],
  '/two-factor/enable': ['password'],
  '/two-factor/verify-totp': ['code'],
  '/two-factor/verify-backup-code': ['code'],
  '/two-factor/generate-backup-codes': ['password'],
  '/change-password': ['currentPassword', 'newPassword'],
  '/sign-out': [],
};
/** Limited per internet address too, beside the lock on the account. */
const CHECKS_A_SECRET = new Set([
  '/sign-in/email',
  '/two-factor/verify-totp',
  '/two-factor/verify-backup-code',
  '/two-factor/enable',
  '/two-factor/generate-backup-codes',
  '/change-password',
]);
const LOGGED: Record<string, string> = {
  '/two-factor/verify-totp': 'admin.sign_in',
  '/two-factor/verify-backup-code': 'admin.sign_in_with_recovery_code',
  '/two-factor/generate-backup-codes': 'admin.new_recovery_codes',
  '/change-password': 'admin.password_changed',
};

/** ADM-01: signing in to the console. An email and password alone open nothing but the page to set up the code app. */
@Controller('platform')
export class PlatformAuthController {
  constructor(
    @Inject(PLATFORM_AUTH) private readonly auth: PlatformAuth | null,
    @Inject(CONSOLE_DATABASE) private readonly database: ConsoleDatabase | null,
    private readonly limits: RateLimiter,
  ) {}

  @Public()
  @Get('me')
  async me(@Req() req: ApiRequest): Promise<PlatformMe> {
    const { auth, database } = this.served(req);
    const session = await adminSession(auth, database, req);
    if (!session) throw new UnauthorizedException('Sign in first');
    const { id, name, email, twoFactorEnabled } = session.admin;
    return { id, name, email, ready: twoFactorEnabled };
  }

  @Public()
  @All('auth/*path')
  async handle(@Req() req: ApiRequest, @Res() res: ApiResponse): Promise<void> {
    const { auth, database } = this.served(req);
    const path = new URL(req.originalUrl, 'http://api.local').pathname.replace(
      PLATFORM_AUTH_PATH,
      '',
    );
    if (!PLATFORM_AUTH_ROUTES.has(`${req.method ?? 'GET'} ${path}`)) throw new NotFoundException();

    const before = await adminSession(auth, database, req);
    // A password alone may set up the code app, once; whoever has done so needs it for everything else.
    if (before && !before.admin.twoFactorEnabled && /password|backup/.test(path))
      throw new ForbiddenException({ code: 'SECOND_FACTOR_NEEDED' });

    const headers = toHeaders(req.headers);
    headers.delete('content-length');
    headers.set('content-type', 'application/json');
    headers.set('x-forwarded-for', clientAddress(req));
    const given = (req.body ?? {}) as Record<string, unknown>;
    const body = Object.fromEntries(FIELDS[path]!.map((field) => [field, given[field]]));
    if (path === '/change-password') body.revokeOtherSessions = true;
    const answerTo = () =>
      auth.handler(
        new Request(new URL(`${PLATFORM_AUTH_PATH}${path}`, process.env.API_URL), {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        }),
      );
    const response = CHECKS_A_SECRET.has(path)
      ? await this.limits.perAddress(req, 'consoleSecret', answerTo, (result) => result.ok)
      : await answerTo();
    const answer = (await response.json().catch(() => ({}))) as Answer;
    if (response.ok) {
      const adminId = answer.user?.id ?? before?.admin.id;
      // Setting up the code app replaces the session, and then the answer names the old one: the cookie is right.
      const token =
        /session_token=([^.;]+)\./.exec(response.headers.getSetCookie().join('\n'))?.[1] ??
        answer.token;
      if (adminId && token && path.startsWith('/two-factor/verify'))
        await this.signedIn(database, {
          adminId,
          token,
          code: path === '/two-factor/verify-totp' ? String(body.code) : null,
          firstTime: !!before && !before.admin.twoFactorEnabled,
        });
      if (adminId && LOGGED[path]) await this.log(database, adminId, LOGGED[path]);
    }

    res.statusCode = response.status;
    res.setHeader('cache-control', 'no-store');
    res.setHeader('content-type', 'application/json');
    const cookies = response.headers.getSetCookie();
    if (cookies.length > 0) res.setHeader('set-cookie', cookies);
    res.end(JSON.stringify(response.ok ? told(path, answer) : refusal(answer)));
  }

  private served(req: ApiRequest) {
    if (!this.auth || !this.database) throw notServed();
    assertFromConsole(req);
    return { auth: this.auth, database: this.database };
  }

  private async signedIn(
    database: ConsoleDatabase,
    by: { adminId: string; token: string; code: string | null; firstTime: boolean },
  ): Promise<void> {
    const fresh = await database.tx(async (tx) => {
      // RFC 6238: a code signs in once. Somebody who watched it being typed cannot use it again.
      if (by.code && !(await useCode(tx, by.adminId, by.code))) {
        await tx.delete(platformAdminSessions).where(eq(platformAdminSessions.token, by.token));
        return false;
      }
      // Sessions opened with the password alone, before there was a code, end here.
      if (by.firstTime) {
        await tx
          .delete(platformAdminSessions)
          .where(
            and(
              eq(platformAdminSessions.userId, by.adminId),
              ne(platformAdminSessions.token, by.token),
            ),
          );
      }
      return true;
    });
    if (!fresh) throw new UnauthorizedException(CODE_USED);
  }

  private log(database: ConsoleDatabase, adminId: string, action: string): Promise<void> {
    return database.tx(async (tx) => {
      const [admin] = await tx.select().from(platformAdmins).where(eq(platformAdmins.id, adminId));
      await logAdmin(
        tx,
        { adminId, email: admin!.email },
        { action, entityType: 'platform_admin', entityId: adminId },
      );
    });
  }
}

interface Answer {
  token?: string;
  user?: { id: string };
  twoFactorRedirect?: boolean;
  totpURI?: string;
  backupCodes?: string[];
  code?: string;
  message?: string;
}

/** What the browser needs to know and no more: the session's token stays in its cookie. */
function told(path: string, answer: Answer) {
  if (path === '/sign-in/email') return { next: answer.twoFactorRedirect ? 'code' : 'set_up' };
  return {
    ...(answer.totpURI ? { totpURI: answer.totpURI } : {}),
    ...(answer.backupCodes ? { backupCodes: answer.backupCodes } : {}),
  };
}
const refusal = ({ code, message }: Answer) => ({
  code: code ?? 'REFUSED',
  message: message ?? 'That did not work. Try again.',
});
