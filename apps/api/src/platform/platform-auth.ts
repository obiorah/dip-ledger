import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware, isAPIError } from 'better-auth/api';
import { twoFactor } from 'better-auth/plugins/two-factor';
import {
  platformAdminAccounts,
  platformAdminSessions,
  platformAdminTwoFactors,
  platformAdminVerifications,
  platformAdmins,
  sql,
  type ConsoleDatabase,
} from '@dip-ledger/db';
import { MAX_FAILED_SIGN_INS, SIGN_IN_LOCK_SECONDS } from '@dip-ledger/domain';
import type { MailService } from '../mail/mail.service.js';

// ADM-01, NFR-09, ADR 0031: a second Better Auth, for platform admins alone: other tables, another cookie, another
// connection. Nobody can sign up; admins are made by a command on the server (cli.ts).

/** Signed out after an hour without a request, and after 12 hours whatever happens (PlatformAdminGuard). */
const IDLE_SECONDS = 60 * 60;
export const SESSION_MAX_MS = 12 * 60 * 60 * 1000;
export const PLATFORM_AUTH_PATH = '/platform/auth';
export const PLATFORM_AUTH = Symbol('PLATFORM_AUTH');

/** What Better Auth may serve to the console. Turning the second factor off is not among it. */
export const PLATFORM_AUTH_ROUTES = new Set([
  'POST /sign-in/email',
  'POST /two-factor/enable',
  'POST /two-factor/verify-totp',
  'POST /two-factor/verify-backup-code',
  'POST /two-factor/generate-backup-codes',
  'POST /change-password',
  'POST /sign-out',
]);

export function createPlatformAuth(
  settings: { secret: string; apiUrl: string; adminUrl: string },
  { db }: ConsoleDatabase,
  mail: MailService,
) {
  const emailIn = (body: unknown) => {
    const email = (body as { email?: unknown } | undefined)?.email;
    return typeof email === 'string' ? email : null;
  };
  return betterAuth({
    appName: 'Dip Ledger Console',
    baseURL: settings.apiUrl,
    basePath: PLATFORM_AUTH_PATH,
    secret: settings.secret,
    trustedOrigins: [settings.adminUrl],
    telemetry: { enabled: false },
    // RateLimiter counts instead. Better Auth's own is on in production only, allows 3 sign-ins in 10 seconds, and
    // without an address it is sure of puts every caller in one count.
    rateLimit: { enabled: false },
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: platformAdmins,
        session: platformAdminSessions,
        account: platformAdminAccounts,
        verification: platformAdminVerifications,
        twoFactor: platformAdminTwoFactors,
      },
    }),
    advanced: {
      database: { generateId: 'uuid' },
      cookiePrefix: 'dl-console',
      // For this host only, and never sent along from another site.
      defaultCookieAttributes: { sameSite: 'strict' },
    },
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12 },
    session: { expiresIn: IDLE_SECONDS, updateAge: 5 * 60 },
    plugins: [
      twoFactor({
        issuer: 'Dip Ledger Console',
        accountLockout: {
          enabled: true,
          maxFailedAttempts: MAX_FAILED_SIGN_INS,
          durationSeconds: SIGN_IN_LOCK_SECONDS,
        },
      }),
    ],
    hooks: {
      // As for tenant accounts (PLT-03): five wrong passwords lock the account for 15 minutes.
      before: createAuthMiddleware(async (ctx) => {
        const email = ctx.path === '/sign-in/email' ? emailIn(ctx.body) : null;
        if (!email) return;
        const { rows } = await db.execute<{ refused: boolean }>(
          sql`SELECT coalesce(locked_until > now(), false) AS refused
                FROM platform_admins WHERE lower(email) = lower(${email})`,
        );
        if (rows[0]?.refused)
          throw new APIError('FORBIDDEN', {
            code: 'ACCOUNT_LOCKED',
            message: 'Too many failed sign-in attempts. Try again in 15 minutes.',
          });
      }),
      after: createAuthMiddleware(async (ctx) => {
        const email = ctx.path === '/sign-in/email' ? emailIn(ctx.body) : null;
        if (!email) return;
        if (!isAPIError(ctx.context.returned)) {
          await db.execute(
            sql`UPDATE platform_admins SET failed_sign_in_count = 0, locked_until = NULL
                 WHERE lower(email) = lower(${email})`,
          );
          return;
        }
        await countFailure(db, mail, email);
      }),
    },
  });
}

/** PLT-03: one more wrong password. The fifth locks the account for 15 minutes, and its admin is told. */
export async function countFailure(
  db: ConsoleDatabase['db'],
  mail: MailService,
  email: string,
): Promise<void> {
  const { rows } = await db.execute<{ locked: boolean }>(
    sql`UPDATE platform_admins
           SET failed_sign_in_count = CASE WHEN failed_sign_in_count + 1 >= ${MAX_FAILED_SIGN_INS}
                                           THEN 0 ELSE failed_sign_in_count + 1 END,
               locked_until = CASE WHEN failed_sign_in_count + 1 >= ${MAX_FAILED_SIGN_INS}
                                   THEN now() + make_interval(secs => ${SIGN_IN_LOCK_SECONDS})
                                   ELSE locked_until END
         WHERE lower(email) = lower(${email})
     RETURNING failed_sign_in_count = 0 AS locked`,
  );
  if (rows[0]?.locked)
    await mail.send({
      to: email,
      subject: 'Your Dip Ledger console account was locked',
      text:
        `There were ${MAX_FAILED_SIGN_INS} failed attempts to sign in to the platform console as you, so ` +
        `the account is locked for ${SIGN_IN_LOCK_SECONDS / 60} minutes. If this wasn't you, change your ` +
        'password after the lock ends.',
    });
}

export type PlatformAuth = ReturnType<typeof createPlatformAuth>;
