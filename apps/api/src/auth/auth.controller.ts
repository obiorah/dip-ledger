import { All, Controller, Inject, NotFoundException, Req, Res } from '@nestjs/common';
import {
  and,
  eq,
  isNull,
  ne,
  sessions,
  sql,
  users,
  type SQL,
  type TenantDatabase,
} from '@dip-ledger/db';
import { TENANT_DATABASE } from '../database/database.module.js';
import { clientAddress } from '../common/client-address.js';
import { RateLimiter, type AddressLimit } from '../common/rate-limiter.js';
import { toHeaders, type ApiRequest, type ApiResponse } from '../common/http.js';
import { sha256 } from './tokens.js';
import { AUTH } from './auth.tokens.js';
import { AUTH_ROUTES, type Auth } from './auth.config.js';
import { Public } from './decorators.js';
import { dropSessionPush } from '../notifications/push-tokens.js';

/** Each email address gets this many codes an hour, whether or not it has an account, as at sign-up. */
const CODES_PER_EMAIL = 5;
/** And each person this many tries an hour at their present password, when they change it. */
const PASSWORD_TRIES = 10;
/** The routes that send an email or check a secret. Wrong passwords also lock the account (PLT-03). */
const LIMITED: Record<string, AddressLimit> = {
  '/sign-in/email': 'secret',
  '/sign-in/email-otp': 'secret',
  '/email-otp/reset-password': 'secret',
  '/change-password': 'secret',
  '/email-otp/send-verification-otp': 'emailCode',
  '/forget-password/email-otp': 'emailCode',
};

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
    private readonly limits: RateLimiter,
  ) {}

  @Public()
  @All('*path')
  async handle(@Req() req: ApiRequest, @Res() res: ApiResponse): Promise<void> {
    const url = new URL(req.originalUrl, 'http://api.local');
    const path = url.pathname.replace(/^\/auth/, '');
    if (!AUTH_ROUTES.has(`${req.method ?? 'GET'} ${path}`)) throw new NotFoundException();

    const headers = toHeaders(req.headers);
    headers.delete('content-length');
    // The session keeps the address we found, never one the caller typed.
    headers.set('x-forwarded-for', clientAddress(req));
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
    const answer = () =>
      this.db.withUser(session?.user.id ?? null, async (tx) => {
        // Codes asked for at the same moment for one address take turns: each replaces the code before it, and two at
        // once would meet on the one row an address has.
        if (LIMITED[path] === 'emailCode')
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtext(${`email-code:${emailOf(req.body)}`}))`,
          );
        return this.auth.handler(request);
      });
    const limit = LIMITED[path];
    const response = limit
      ? await this.limits.perAddress(
          req,
          limit,
          async () => {
            if (limit === 'emailCode') await this.countCode(req.body);
            if (session && path === '/change-password')
              await this.limits.perHour(
                `password:${session.user.id}`,
                PASSWORD_TRIES,
                `You tried to change your password ${PASSWORD_TRIES} times`,
              );
            return answer();
          },
          // A wrong password is a 401; a locked account or a wrong code another refusal.
          (result) => limit === 'secret' && result.ok,
        )
      : await answer();

    // NFR-04: a browser has one session. Signing in again ends the one it had; a device's is ended by the device.
    if (response.ok && path.startsWith('/sign-in/') && session)
      await this.endSessions(session.user.id, eq(sessions.id, session.session.id));
    // NFR-04: a new password signs the person out of every other browser.
    if (response.ok && path === '/change-password' && session)
      await this.endSessions(session.user.id, ne(sessions.id, session.session.id));
    if (response.ok && path === '/email-otp/reset-password') await this.endSessionsOf(req.body);

    res.statusCode = response.status;
    response.headers.forEach((value, name) => {
      if (name !== 'set-cookie') res.setHeader(name, value);
    });
    const cookies = response.headers.getSetCookie();
    if (cookies.length > 0) res.setHeader('set-cookie', cookies);
    res.end(Buffer.from(await response.arrayBuffer()));
  }

  private async endSessionsOf(body: unknown): Promise<void> {
    const { email } = body as { email: string };
    const [user] = await this.db.withUser(null, (tx) =>
      tx
        .select({ id: users.id })
        .from(users)
        .where(eq(sql`lower(${users.email})`, email.toLowerCase())),
    );
    if (user) await this.endSessions(user.id);
  }

  /** A session on a station's device was opened with a PIN, not with the password, and goes on. */
  private async endSessions(userId: string, which?: SQL): Promise<void> {
    const ended = await this.db.withUser(userId, (tx) =>
      tx
        .delete(sessions)
        .where(and(eq(sessions.userId, userId), isNull(sessions.deviceId), which))
        .returning({ id: sessions.id }),
    );
    for (const { id } of ended) await dropSessionPush(this.db, { id, userId, deviceId: null });
  }

  /** Counted for an address without an account too, so the answer does not tell which it is. */
  private async countCode(body: unknown): Promise<void> {
    const email = emailOf(body);
    if (!email) return;
    await this.limits.perHour(
      `code:${sha256(email)}`,
      CODES_PER_EMAIL,
      `We sent ${CODES_PER_EMAIL} codes to this address`,
    );
  }
}

function emailOf(body: unknown): string {
  const email = (body as { email?: unknown } | undefined)?.email;
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}
