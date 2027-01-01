import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware, isAPIError } from 'better-auth/api';
import { bearer } from 'better-auth/plugins/bearer';
import { emailOTP } from 'better-auth/plugins/email-otp';
import { organization } from 'better-auth/plugins/organization';
import {
  accounts,
  invitations,
  memberships,
  sessions,
  sql,
  tenants,
  users,
  verifications,
  type TenantDatabase,
} from '@dip-ledger/db';
import {
  EMAIL_CODE_LENGTH,
  EMAIL_CODE_TTL_SECONDS,
  MAX_FAILED_SIGN_INS,
  SIGN_IN_LOCK_SECONDS,
} from '@dip-ledger/domain';
import type { MailService } from '../mail/mail.service.js';
import { COMMON_PASSWORD, isCommonPassword } from './common-passwords.js';

// Better Auth with the organization plugin, organization = tenant (locked decision; ADR 0002).
// Its Drizzle adapter gets the database's contextDb, so every query it makes runs inside the
// request's withUser transaction and is subject to RLS like the rest of the API.

export interface AuthSettings {
  secret: string;
  /** Public URL of this API, e.g. https://api.dipledger.com. */
  apiUrl: string;
  /** Origins allowed to call /auth with cookies: the web app. The admin console has its own (ADR 0031). */
  trustedOrigins: string[];
  /** e.g. ".dipledger.com" in staging and production so app. and api. share the session cookie. */
  cookieDomain: string | undefined;
  /**
   * Staging and production share dipledger.com, so a browser sends each the other's cookies. Under one name,
   * signing in to staging would sign the person out of production, and hand staging the production session.
   */
  cookiePrefix: string | undefined;
}

/** The start of the BETTER_AUTH_SECRET placeholder in .env.example, which is public. */
export const EXAMPLE_AUTH_SECRET_PREFIX = 'local-only-change-me-';

export function authSettingsFromEnv(env: NodeJS.ProcessEnv = process.env): AuthSettings {
  const required = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`${name} is not set. Add it to .env (see .env.example).`);
    return value;
  };
  const secret = required('BETTER_AUTH_SECRET');
  // NFR-05: production must not sign sessions with the public example secret.
  if (env.NODE_ENV === 'production' && secret.startsWith(EXAMPLE_AUTH_SECRET_PREFIX)) {
    throw new Error(
      'BETTER_AUTH_SECRET is the public value from .env.example. Set a new random secret before starting in production.',
    );
  }
  return {
    secret,
    apiUrl: required('API_URL'),
    trustedOrigins: [required('APP_URL')],
    cookieDomain: env.AUTH_COOKIE_DOMAIN || undefined,
    cookiePrefix: env.APP_ENVIRONMENT === 'staging' ? 'dl-staging' : undefined,
  };
}

/** The routes Better Auth may serve. Anything else under /auth is a 404, whatever plugins add. */
export const AUTH_ROUTES = new Set([
  'POST /sign-in/email',
  'POST /sign-in/email-otp',
  'POST /email-otp/send-verification-otp',
  'POST /forget-password/email-otp',
  'POST /email-otp/reset-password',
  'POST /change-password',
  'POST /sign-out',
  'GET /get-session',
  // PLT-08 / ROLE-06: the tenant switcher. Staff, roles and invitations go through our own
  // endpoints, which check permissions, stations and plan limits; the plugin's are not exposed.
  'GET /organization/list',
  'POST /organization/set-active',
]);

/** Where a person chooses a password, and the field it is in. */
const NEW_PASSWORDS: Record<string, string> = {
  '/change-password': 'newPassword',
  '/email-otp/reset-password': 'password',
};

const LOCKOUT_PATHS = new Set(['/sign-in/email', '/sign-in/email-otp']);

export function createAuth(settings: AuthSettings, database: TenantDatabase, mail: MailService) {
  const db = database.contextDb;

  const findUser = async (email: string) => {
    // Compare in SQL: the driver hands raw timestamps back as strings, not Dates.
    const result = await db.execute<{ id: string; locked: boolean }>(
      sql`SELECT id, coalesce(locked_until > now(), false) AS locked
            FROM users WHERE lower(email) = lower(${email})`,
    );
    return result.rows[0];
  };

  return betterAuth({
    appName: 'Dip Ledger',
    baseURL: settings.apiUrl,
    basePath: '/auth',
    secret: settings.secret,
    trustedOrigins: settings.trustedOrigins,
    telemetry: { enabled: false },
    // RateLimiter counts instead. Better Auth's own is on in production only, allows 3 sign-ins in 10 seconds, and
    // without an address it is sure of puts every caller in one count.
    rateLimit: { enabled: false },
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: users,
        session: sessions,
        account: accounts,
        verification: verifications,
        organization: tenants,
        member: memberships,
        invitation: invitations,
      },
    }),
    advanced: {
      database: { generateId: 'uuid' },
      ...(settings.cookiePrefix ? { cookiePrefix: settings.cookiePrefix } : {}),
      ...(settings.cookieDomain
        ? { crossSubDomainCookies: { enabled: true, domain: settings.cookieDomain } }
        : {}),
    },
    // Owners are created by sign-up (ONB, P1.8) or the seed; staff by invitation (PLT-04).
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 8 },
    session: {
      additionalFields: {
        deviceId: { type: 'string', required: false, input: false },
      },
    },
    disabledPaths: ['/sign-up/email'],
    plugins: [
      organization({
        allowUserToCreateOrganization: false,
        disableOrganizationDeletion: true,
        schema: {
          session: { fields: { activeOrganizationId: 'activeTenantId' } },
          member: { fields: { organizationId: 'tenantId' } },
          invitation: { fields: { organizationId: 'tenantId' } },
        },
      }),
      // PLT-03: a 6-digit code by email, valid for 10 minutes.
      emailOTP({
        otpLength: EMAIL_CODE_LENGTH,
        expiresIn: EMAIL_CODE_TTL_SECONDS,
        disableSignUp: true,
        storeOTP: 'hashed',
        async sendVerificationOTP({ email, otp, type }) {
          const subject =
            type === 'forget-password'
              ? 'Your Dip Ledger password reset code'
              : 'Your Dip Ledger sign-in code';
          await mail.send({
            to: email,
            subject,
            text: `Your code is ${otp}. It expires in ${EMAIL_CODE_TTL_SECONDS / 60} minutes.\n\nIf you didn't ask for it, ignore this email.`,
          });
        },
      }),
      // Station-app sessions send the token as a bearer header instead of a cookie.
      bearer(),
    ],
    hooks: {
      // PLT-03: a locked account can't sign in, with either password or code.
      before: createAuthMiddleware(async (ctx) => {
        const chosen = (ctx.body as Record<string, unknown> | undefined)?.[
          NEW_PASSWORDS[ctx.path] ?? ''
        ];
        if (typeof chosen === 'string' && isCommonPassword(chosen))
          throw new APIError('BAD_REQUEST', COMMON_PASSWORD);
        if (!LOCKOUT_PATHS.has(ctx.path)) return;
        const email = (ctx.body as { email?: unknown } | undefined)?.email;
        if (typeof email !== 'string') return;
        const user = await findUser(email);
        if (user?.locked) {
          throw new APIError('FORBIDDEN', {
            code: 'ACCOUNT_LOCKED',
            message: 'Too many failed sign-in attempts. Try again in 15 minutes.',
          });
        }
      }),
      // PLT-03: five failures lock the account for 15 minutes and email the person.
      after: createAuthMiddleware(async (ctx) => {
        if (!LOCKOUT_PATHS.has(ctx.path)) return;
        const email = (ctx.body as { email?: unknown } | undefined)?.email;
        if (typeof email !== 'string') return;
        const user = await findUser(email);
        if (!user) return;
        if (!isAPIError(ctx.context.returned)) {
          await db.execute(
            sql`UPDATE users SET failed_sign_in_count = 0, locked_until = NULL WHERE id = ${user.id}`,
          );
          return;
        }
        const result = await db.execute<{ failed_sign_in_count: number }>(
          sql`UPDATE users SET failed_sign_in_count = failed_sign_in_count + 1, updated_at = now()
               WHERE id = ${user.id} RETURNING failed_sign_in_count`,
        );
        if ((result.rows[0]?.failed_sign_in_count ?? 0) < MAX_FAILED_SIGN_INS) return;
        await db.execute(
          sql`UPDATE users SET failed_sign_in_count = 0,
                     locked_until = now() + make_interval(secs => ${SIGN_IN_LOCK_SECONDS})
               WHERE id = ${user.id}`,
        );
        await mail.send({
          to: email,
          subject: 'Your Dip Ledger account was locked',
          text:
            `There were ${MAX_FAILED_SIGN_INS} failed attempts to sign in to your account, so it is locked ` +
            `for ${SIGN_IN_LOCK_SECONDS / 60} minutes. If this wasn't you, change your password after the lock ends.`,
        });
      }),
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
